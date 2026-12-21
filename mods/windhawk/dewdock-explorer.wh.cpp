// ==WindhawkMod==
// @id              dewdock-explorer
// @name            DewDock Explorer
// @description     Applies DewDock window-level styling to File Explorer windows and reports status
// @version         0.1.0
// @author          DewDock
// @include         explorer.exe
// @architecture    x86-64
// @compilerOptions -ldwmapi -lole32 -lshell32 -luuid
// ==/WindhawkMod==

// ==WindhawkModReadme==
/*
# DewDock Explorer

Window-level integration for DewDock. It reads
`%APPDATA%\glass-dock\windhawk\theme.json` and applies only to top-level
File Explorer windows (`CabinetWClass`). The desktop, taskbar, trays, dialogs
and other shell windows are never modified.

The mod writes `status-explorer.json` next to `theme.json`. It does not write
`theme.json`, install Windhawk, or change any Windhawk settings.
*/
// ==/WindhawkModReadme==

#include <windows.h>
#include <dwmapi.h>
#include <shlobj.h>
#include <shlwapi.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif
#ifndef DWMWA_WINDOW_CORNER_PREFERENCE
#define DWMWA_WINDOW_CORNER_PREFERENCE 33
#endif
#ifndef DWMWA_BORDER_COLOR
#define DWMWA_BORDER_COLOR 34
#endif
#ifndef DWMWA_SYSTEMBACKDROP_TYPE
#define DWMWA_SYSTEMBACKDROP_TYPE 38
#endif
#ifndef DWMSBT_AUTO
#define DWMSBT_AUTO 0
#define DWMSBT_NONE 1
#define DWMSBT_MAINWINDOW 2
#define DWMSBT_TRANSIENTWINDOW 3
#define DWMSBT_TABBEDWINDOW 4
#endif
#ifndef DWMWCP_DEFAULT
#define DWMWCP_DEFAULT 0
#define DWMWCP_DONOTROUND 1
#define DWMWCP_ROUND 2
#define DWMWCP_ROUNDSMALL 3
#endif

namespace {

constexpr wchar_t kModVersion[] = L"0.1.0";
constexpr wchar_t kTargetFile[] = L"status-explorer.json";
constexpr wchar_t kTargetName[] = L"explorer";
constexpr const char* kThemeSchema = "dewdock.windhawk-theme";
constexpr int kThemeVersion = 1;
constexpr DWORD kSupportedBuilds[] = {26100, 26200, 26300};
constexpr int kPollMs = 1000;
constexpr int kHeartbeatMs = 30000;
constexpr ULONGLONG kFailureThreshold = 3;

// ---- Minimal JSON reader -------------------------------------------------

struct JsonValue {
    enum class Type { Null, Bool, Number, String, Array, Object };

    Type type = Type::Null;
    bool boolean = false;
    double number = 0;
    std::string string;
    std::vector<JsonValue> array;
    std::map<std::string, JsonValue, std::less<>> object;

    const JsonValue* Find(const char* key) const {
        if (type != Type::Object) return nullptr;
        auto it = object.find(key);
        return it == object.end() ? nullptr : &it->second;
    }
};

class JsonParser {
public:
    explicit JsonParser(const std::string& text) : text_(text) {}

    bool Parse(JsonValue& out, std::string& error) {
        SkipWhitespace();
        if (!ParseValue(out, error)) return false;
        SkipWhitespace();
        if (pos_ != text_.size()) {
            error = "trailing-characters";
            return false;
        }
        return true;
    }

private:
    void SkipWhitespace() {
        while (pos_ < text_.size()) {
            char c = text_[pos_];
            if (c != ' ' && c != '\t' && c != '\r' && c != '\n') break;
            ++pos_;
        }
    }

    bool Fail(std::string& error, const char* message) {
        if (error.empty()) error = message;
        return false;
    }

    bool ParseValue(JsonValue& out, std::string& error) {
        SkipWhitespace();
        if (pos_ >= text_.size()) return Fail(error, "unexpected-end");
        char c = text_[pos_];
        switch (c) {
            case '{':
                return ParseObject(out, error);
            case '[':
                return ParseArray(out, error);
            case '"':
                out.type = JsonValue::Type::String;
                return ParseString(out.string, error);
            case 't':
                if (text_.compare(pos_, 4, "true") != 0) return Fail(error, "invalid-literal");
                pos_ += 4;
                out.type = JsonValue::Type::Bool;
                out.boolean = true;
                return true;
            case 'f':
                if (text_.compare(pos_, 5, "false") != 0) return Fail(error, "invalid-literal");
                pos_ += 5;
                out.type = JsonValue::Type::Bool;
                out.boolean = false;
                return true;
            case 'n':
                if (text_.compare(pos_, 4, "null") != 0) return Fail(error, "invalid-literal");
                pos_ += 4;
                out.type = JsonValue::Type::Null;
                return true;
            default:
                return ParseNumber(out, error);
        }
    }

    bool ParseObject(JsonValue& out, std::string& error) {
        out.type = JsonValue::Type::Object;
        ++pos_;
        SkipWhitespace();
        if (pos_ < text_.size() && text_[pos_] == '}') {
            ++pos_;
            return true;
        }
        while (true) {
            SkipWhitespace();
            if (pos_ >= text_.size() || text_[pos_] != '"') return Fail(error, "expected-key");
            std::string key;
            if (!ParseString(key, error)) return false;
            SkipWhitespace();
            if (pos_ >= text_.size() || text_[pos_] != ':') return Fail(error, "expected-colon");
            ++pos_;
            JsonValue value;
            if (!ParseValue(value, error)) return false;
            out.object[std::move(key)] = std::move(value);
            SkipWhitespace();
            if (pos_ >= text_.size()) return Fail(error, "unexpected-end");
            if (text_[pos_] == '}') {
                ++pos_;
                return true;
            }
            if (text_[pos_] != ',') return Fail(error, "expected-comma");
            ++pos_;
        }
    }

    bool ParseArray(JsonValue& out, std::string& error) {
        out.type = JsonValue::Type::Array;
        ++pos_;
        SkipWhitespace();
        if (pos_ < text_.size() && text_[pos_] == ']') {
            ++pos_;
            return true;
        }
        while (true) {
            JsonValue value;
            if (!ParseValue(value, error)) return false;
            out.array.push_back(std::move(value));
            SkipWhitespace();
            if (pos_ >= text_.size()) return Fail(error, "unexpected-end");
            if (text_[pos_] == ']') {
                ++pos_;
                return true;
            }
            if (text_[pos_] != ',') return Fail(error, "expected-comma");
            ++pos_;
        }
    }

    static void AppendUtf8(std::string& out, unsigned int cp) {
        if (cp <= 0x7f) {
            out.push_back(static_cast<char>(cp));
        } else if (cp <= 0x7ff) {
            out.push_back(static_cast<char>(0xc0 | (cp >> 6)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
        } else if (cp <= 0xffff) {
            out.push_back(static_cast<char>(0xe0 | (cp >> 12)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
        } else {
            out.push_back(static_cast<char>(0xf0 | (cp >> 18)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
        }
    }

    bool ParseString(std::string& out, std::string& error) {
        if (pos_ >= text_.size() || text_[pos_] != '"') return Fail(error, "expected-string");
        ++pos_;
        out.clear();
        while (pos_ < text_.size()) {
            unsigned char c = static_cast<unsigned char>(text_[pos_++]);
            if (c == '"') return true;
            if (c < 0x20) return Fail(error, "control-character");
            if (c != '\\') {
                out.push_back(static_cast<char>(c));
                continue;
            }
            if (pos_ >= text_.size()) return Fail(error, "unexpected-end");
            char esc = text_[pos_++];
            switch (esc) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    if (pos_ + 4 > text_.size()) return Fail(error, "invalid-unicode");
                    unsigned int cp = 0;
                    for (int i = 0; i < 4; ++i) {
                        char h = text_[pos_++];
                        cp <<= 4;
                        if (h >= '0' && h <= '9') cp |= static_cast<unsigned int>(h - '0');
                        else if (h >= 'a' && h <= 'f') cp |= static_cast<unsigned int>(h - 'a' + 10);
                        else if (h >= 'A' && h <= 'F') cp |= static_cast<unsigned int>(h - 'A' + 10);
                        else return Fail(error, "invalid-unicode");
                    }
                    AppendUtf8(out, cp);
                    break;
                }
                default:
                    return Fail(error, "invalid-escape");
            }
        }
        return Fail(error, "unterminated-string");
    }

    bool ParseNumber(JsonValue& out, std::string& error) {
        size_t start = pos_;
        if (pos_ < text_.size() && (text_[pos_] == '-' || text_[pos_] == '+')) ++pos_;
        bool digits = false;
        while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9') {
            ++pos_;
            digits = true;
        }
        if (pos_ < text_.size() && text_[pos_] == '.') {
            ++pos_;
            while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9') ++pos_;
        }
        if (pos_ < text_.size() && (text_[pos_] == 'e' || text_[pos_] == 'E')) {
            ++pos_;
            if (pos_ < text_.size() && (text_[pos_] == '-' || text_[pos_] == '+')) ++pos_;
            while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9') ++pos_;
        }
        if (!digits) return Fail(error, "invalid-number");
        std::string token = text_.substr(start, pos_ - start);
        char* end = nullptr;
        double value = std::strtod(token.c_str(), &end);
        if (!end || *end != '\0') return Fail(error, "invalid-number");
        out.type = JsonValue::Type::Number;
        out.number = value;
        return true;
    }

    const std::string& text_;
    size_t pos_ = 0;
};

// ---- Theme model ---------------------------------------------------------

struct GlassStyle {
    bool enabled = true;
    std::string tint = "#10121A";
    double darkAlpha = 0.72;
    double lightAlpha = 0.8;
    double blurPx = 20;
    double rimAlpha = 0.12;
    int cornerRadius = 12;
    bool darkTitle = true;
    bool darkTitleExplicit = false;
    std::string backdrop = "acrylic";
};

struct Theme {
    bool enabled = false;
    unsigned long long revision = 0;
    std::string themeMode = "auto";
    bool respectHighContrast = true;
    bool respectReducedTransparency = true;
    GlassStyle explorer;
};

double ClampNumber(double value, double minimum, double maximum, double fallback) {
    if (!std::isfinite(value)) return fallback;
    return std::max(minimum, std::min(maximum, value));
}

int ClampInt(int value, int minimum, int maximum, int fallback) {
    if (value < minimum || value > maximum) return fallback;
    return value;
}

bool GetBool(const JsonValue* object, const char* key, bool fallback) {
    if (!object) return fallback;
    const JsonValue* value = object->Find(key);
    return value && value->type == JsonValue::Type::Bool ? value->boolean : fallback;
}

double GetNumber(const JsonValue* object, const char* key, double fallback) {
    if (!object) return fallback;
    const JsonValue* value = object->Find(key);
    return value && value->type == JsonValue::Type::Number ? value->number : fallback;
}

std::string GetString(const JsonValue* object, const char* key, const char* fallback) {
    if (!object) return fallback;
    const JsonValue* value = object->Find(key);
    if (!value || value->type != JsonValue::Type::String) return fallback;
    return value->string;
}

bool ParseVersion(const std::string& text, int parts[3]) {
    parts[0] = parts[1] = parts[2] = 0;
    int index = 0;
    size_t pos = 0;
    while (pos < text.size() && index < 3) {
        if (text[pos] < '0' || text[pos] > '9') return false;
        int value = 0;
        while (pos < text.size() && text[pos] >= '0' && text[pos] <= '9') {
            value = value * 10 + (text[pos] - '0');
            if (value > 100000) return false;
            ++pos;
        }
        parts[index++] = value;
        if (pos < text.size() && text[pos] == '.') {
            ++pos;
            continue;
        }
        break;
    }
    return index > 0;
}

int CompareVersions(const std::string& left, const std::string& right) {
    int a[3], b[3];
    ParseVersion(left, a);
    ParseVersion(right, b);
    for (int i = 0; i < 3; ++i) {
        if (a[i] != b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
}

bool ParseTheme(const JsonValue& root, Theme& theme, std::string& error) {
    if (root.type != JsonValue::Type::Object) {
        error = "theme-root-not-object";
        return false;
    }
    if (GetString(&root, "schema", "") != kThemeSchema) {
        error = "unsupported-theme-schema";
        return false;
    }
    if (GetNumber(&root, "version", 0) != kThemeVersion) {
        error = "unsupported-theme-version";
        return false;
    }
    double revision = GetNumber(&root, "revision", 0);
    if (!(revision >= 1) || std::floor(revision) != revision) {
        error = "invalid-theme-revision";
        return false;
    }
    const JsonValue* limits = root.Find("limits");
    const std::string minVersion = GetString(limits, "minModVersion", "");
    if (!minVersion.empty() && CompareVersions("0.1.0", minVersion) < 0) {
        error = "theme-requires-newer-mod";
        return false;
    }

    theme = Theme{};
    theme.enabled = GetBool(&root, "enabled", false);
    theme.revision = static_cast<unsigned long long>(revision);

    const JsonValue* appearance = root.Find("appearance");
    theme.themeMode = GetString(appearance, "themeMode", "auto");
    theme.respectHighContrast = GetBool(appearance, "respectHighContrast", true);
    theme.respectReducedTransparency = GetBool(appearance, "respectReducedTransparency", true);
    const JsonValue* glass = appearance ? appearance->Find("glass") : nullptr;
    const JsonValue* radius = appearance ? appearance->Find("radius") : nullptr;

    const JsonValue* targets = root.Find("targets");
    const JsonValue* explorer = targets ? targets->Find("explorer") : nullptr;
    const JsonValue* window = explorer ? explorer->Find("window") : nullptr;
    const JsonValue* titleBar = explorer ? explorer->Find("titleBar") : nullptr;

    theme.explorer.enabled = GetBool(explorer, "enabled", true);
    theme.explorer.tint = GetString(window, "tint", "#10121A");
    theme.explorer.darkAlpha = ClampNumber(GetNumber(window, "darkAlpha", 0.72), 0.0, 1.0, 0.72);
    theme.explorer.lightAlpha = ClampNumber(GetNumber(window, "lightAlpha", 0.8), 0.0, 1.0, 0.8);
    theme.explorer.blurPx = ClampNumber(GetNumber(window, "blurPx", 20), 0.0, 100.0, 20);
    theme.explorer.rimAlpha = ClampNumber(GetNumber(glass, "rimAlpha", 0.12), 0.0, 1.0, 0.12);
    theme.explorer.cornerRadius = ClampInt(static_cast<int>(GetNumber(window, "cornerRadius", 12)), 0, 60, 12);
    theme.explorer.darkTitle = GetBool(titleBar, "dark", theme.themeMode != "light");
    if (titleBar) {
        const JsonValue* darkValue = titleBar->Find("dark");
        theme.explorer.darkTitleExplicit = darkValue && darkValue->type == JsonValue::Type::Bool;
    }
    theme.explorer.backdrop = GetString(window, "backdrop", "acrylic");
    (void)radius;
    return true;
}

// ---- Small Win32 helpers -------------------------------------------------

std::string WideToUtf8(const std::wstring& value) {
    if (value.empty()) return {};
    int size = WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), nullptr, 0, nullptr, nullptr);
    if (size <= 0) return {};
    std::string result(static_cast<size_t>(size), '\0');
    WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), result.data(), size, nullptr, nullptr);
    return result;
}

std::wstring Utf8ToWide(const std::string& value) {
    if (value.empty()) return {};
    int size = MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), nullptr, 0);
    if (size <= 0) return {};
    std::wstring result(static_cast<size_t>(size), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), result.data(), size);
    return result;
}

std::string IsoNow() {
    SYSTEMTIME st{};
    GetSystemTime(&st);
    char buffer[48];
    std::snprintf(buffer, sizeof(buffer), "%04u-%02u-%02uT%02u:%02u:%02u.%03uZ",
                  st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds);
    return buffer;
}

std::string EscapeJson(const std::string& value) {
    std::string out;
    out.reserve(value.size() + 8);
    for (unsigned char c : value) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buffer[8];
                    std::snprintf(buffer, sizeof(buffer), "\\u%04x", c);
                    out += buffer;
                } else {
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }
    return out;
}

DWORD GetWindowsBuild() {
    using RtlGetVersionFn = LONG(WINAPI*)(PRTL_OSVERSIONINFOW);
    HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
    if (!ntdll) return 0;
    auto fn = reinterpret_cast<RtlGetVersionFn>(GetProcAddress(ntdll, "RtlGetVersion"));
    if (!fn) return 0;
    RTL_OSVERSIONINFOW info{};
    info.dwOSVersionInfoSize = sizeof(info);
    if (fn(&info) != 0) return 0;
    return info.dwBuildNumber;
}

bool IsSupportedBuild(DWORD build) {
    for (DWORD supported : kSupportedBuilds) {
        if (supported == build) return true;
    }
    return false;
}

bool EnsureDataDir(std::wstring& dataDir, std::wstring& themePath, std::wstring& statusPath) {
    PWSTR appData = nullptr;
    HRESULT hr = SHGetKnownFolderPath(FOLDERID_RoamingAppData, KF_FLAG_DEFAULT, nullptr, &appData);
    if (SUCCEEDED(hr) && appData) {
        dataDir = appData;
        CoTaskMemFree(appData);
    } else {
        wchar_t buffer[MAX_PATH];
        DWORD size = GetEnvironmentVariableW(L"APPDATA", buffer, ARRAYSIZE(buffer));
        if (size == 0 || size >= ARRAYSIZE(buffer)) return false;
        dataDir = buffer;
    }
    dataDir += L"\\glass-dock\\windhawk";
    SHCreateDirectoryExW(nullptr, dataDir.c_str(), nullptr);
    themePath = dataDir + L"\\theme.json";
    statusPath = dataDir + L"\\" + kTargetFile;
    return true;
}

bool ReadWholeFile(const std::wstring& path, std::string& out, DWORD& errorCode) {
    out.clear();
    errorCode = ERROR_SUCCESS;
    HANDLE file = CreateFileW(path.c_str(), GENERIC_READ,
                              FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                              nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) {
        errorCode = GetLastError();
        return false;
    }
    LARGE_INTEGER size{};
    if (!GetFileSizeEx(file, &size) || size.QuadPart < 0 || size.QuadPart > 4 * 1024 * 1024) {
        errorCode = GetLastError();
        CloseHandle(file);
        return false;
    }
    out.resize(static_cast<size_t>(size.QuadPart));
    size_t offset = 0;
    while (offset < out.size()) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(out.size() - offset, 65536));
        DWORD read = 0;
        if (!ReadFile(file, out.data() + offset, chunk, &read, nullptr)) {
            errorCode = GetLastError();
            CloseHandle(file);
            return false;
        }
        if (read == 0) break;
        offset += read;
    }
    out.resize(offset);
    CloseHandle(file);
    return true;
}

bool AtomicWriteFile(const std::wstring& path, const std::string& content, DWORD& errorCode) {
    errorCode = ERROR_SUCCESS;
    std::wstring temp = path + L".tmp." + std::to_wstring(GetCurrentProcessId());
    HANDLE file = CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                              FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) {
        errorCode = GetLastError();
        return false;
    }
    size_t offset = 0;
    while (offset < content.size()) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(content.size() - offset, 65536));
        DWORD written = 0;
        if (!WriteFile(file, content.data() + offset, chunk, &written, nullptr)) {
            errorCode = GetLastError();
            CloseHandle(file);
            DeleteFileW(temp.c_str());
            return false;
        }
        offset += written;
    }
    FlushFileBuffers(file);
    CloseHandle(file);
    for (int attempt = 0; attempt < 3; ++attempt) {
        if (MoveFileExW(temp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
            return true;
        }
        errorCode = GetLastError();
        Sleep(20);
    }
    DeleteFileW(temp.c_str());
    return false;
}

// ---- Shared status -------------------------------------------------------

struct ModState {
    std::string state = "no-theme";
    std::string error;
    unsigned long long appliedRevision = 0;
};

std::mutex g_stateMutex;
ModState g_state;
std::atomic<unsigned long long> g_stateVersion{1};
std::atomic<unsigned long long> g_writtenVersion{0};
std::atomic<bool> g_stop{false};
std::thread g_worker;

std::wstring g_dataDir;
std::wstring g_themePath;
std::wstring g_statusPath;
DWORD g_build = 0;
bool g_buildSupported = false;
std::string g_startedAt;

void SetState(const char* state, std::string error, unsigned long long appliedRevision) {
    std::lock_guard<std::mutex> lock(g_stateMutex);
    ModState next;
    next.state = state;
    next.error = std::move(error);
    next.appliedRevision = appliedRevision;
    if (g_state.state != next.state || g_state.error != next.error ||
        g_state.appliedRevision != next.appliedRevision) {
        g_state = std::move(next);
        g_stateVersion.fetch_add(1);
    }
}

bool WriteStatus(std::string& error) {
    ModState state;
    unsigned long long version;
    {
        std::lock_guard<std::mutex> lock(g_stateMutex);
        state = g_state;
        version = g_stateVersion.load();
    }
    char header[512];
    std::snprintf(header, sizeof(header),
                  "{\"schema\":\"dewdock.windhawk-status\",\"version\":1,"
                  "\"target\":\"explorer\",\"modVersion\":\"%s\",\"build\":%lu,"
                  "\"pid\":%lu,\"startedAt\":\"%s\",\"lastSeenAt\":\"%s\","
                  "\"appliedRevision\":%llu,\"state\":\"%s\",\"error\":\"%s\"}",
                  WideToUtf8(kModVersion).c_str(), static_cast<unsigned long>(g_build),
                  static_cast<unsigned long>(GetCurrentProcessId()), g_startedAt.c_str(),
                  IsoNow().c_str(), state.appliedRevision, state.state.c_str(),
                  EscapeJson(state.error).c_str());
    DWORD writeError = ERROR_SUCCESS;
    if (!AtomicWriteFile(g_statusPath, std::string(header), writeError)) {
        error = "status-write-failed:" + std::to_string(writeError);
        return false;
    }
    g_writtenVersion.store(version);
    return true;
}

// ---- Explorer window styling --------------------------------------------

struct SavedWindow {
    bool hasBackdrop = false;
    DWORD backdrop = DWMSBT_AUTO;
    bool hasCorner = false;
    DWORD corner = DWMWCP_DEFAULT;
    bool hasDark = false;
    BOOL dark = FALSE;
    bool hasBorder = false;
    COLORREF border = 0;
};

std::map<HWND, SavedWindow> g_savedWindows;
int g_consecutiveFailures = 0;
bool g_restoreNeeded = false;

bool ParseColor(const std::string& text, COLORREF& out) {
    if (text.size() != 7 || text[0] != '#') return false;
    unsigned int value = 0;
    for (size_t i = 1; i < 7; ++i) {
        char c = text[i];
        value <<= 4;
        if (c >= '0' && c <= '9') value |= static_cast<unsigned int>(c - '0');
        else if (c >= 'a' && c <= 'f') value |= static_cast<unsigned int>(c - 'a' + 10);
        else if (c >= 'A' && c <= 'F') value |= static_cast<unsigned int>(c - 'A' + 10);
        else return false;
    }
    out = RGB((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
    return true;
}

bool UseDarkTheme(const std::string& themeMode) {
    if (themeMode == "dark") return true;
    if (themeMode == "light") return false;
    HKEY key = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                      0, KEY_READ, &key) != ERROR_SUCCESS) {
        return true;
    }
    DWORD value = 0;
    DWORD size = sizeof(value);
    DWORD type = 0;
    bool dark = true;
    if (RegQueryValueExW(key, L"AppsUseLightTheme", nullptr, &type,
                         reinterpret_cast<BYTE*>(&value), &size) == ERROR_SUCCESS &&
        type == REG_DWORD) {
        dark = value == 0;
    }
    RegCloseKey(key);
    return dark;
}

bool TransparencyEffectsEnabled() {
    HKEY key = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                      0, KEY_READ, &key) != ERROR_SUCCESS) {
        return true;
    }
    DWORD value = 1;
    DWORD size = sizeof(value);
    DWORD type = 0;
    bool enabled = true;
    if (RegQueryValueExW(key, L"EnableTransparency", nullptr, &type,
                         reinterpret_cast<BYTE*>(&value), &size) == ERROR_SUCCESS &&
        type == REG_DWORD) {
        enabled = value != 0;
    }
    RegCloseKey(key);
    return enabled;
}

bool HighContrastEnabled() {
    HIGHCONTRASTW info{};
    info.cbSize = sizeof(info);
    if (!SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(info), &info, 0)) return false;
    return (info.dwFlags & HCF_HIGHCONTRASTON) != 0;
}

bool ShouldFallbackNative(const Theme& theme) {
    if (theme.respectHighContrast && HighContrastEnabled()) return true;
    if (theme.respectReducedTransparency && !TransparencyEffectsEnabled()) return true;
    return false;
}

struct AccentPolicy {
    int state;
    DWORD flags;
    DWORD tintColor;
    DWORD animationId;
};

struct WindowCompositionAttributeData {
    int attribute;
    void* data;
    SIZE_T dataSize;
};

bool SetWindowAccent(HWND hwnd, int state, DWORD abgr) {
    using SetWindowCompositionAttributeFn = BOOL(WINAPI*)(HWND, WindowCompositionAttributeData*);
    static auto setAttribute = reinterpret_cast<SetWindowCompositionAttributeFn>(
        GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetWindowCompositionAttribute"));
    if (!setAttribute) return false;
    AccentPolicy policy{state, state == 0 ? 0u : 2u, abgr, 0};
    WindowCompositionAttributeData data{19, &policy, sizeof(policy)};
    return setAttribute(hwnd, &data) != FALSE;
}

void PruneClosedWindows() {
    for (auto it = g_savedWindows.begin(); it != g_savedWindows.end();) {
        if (!IsWindow(it->first)) {
            it = g_savedWindows.erase(it);
        } else {
            ++it;
        }
    }
}

bool ApplyToWindow(HWND hwnd, const Theme& theme) {
    if (!IsWindow(hwnd)) return false;
    auto existing = g_savedWindows.find(hwnd);
    if (existing == g_savedWindows.end()) {
        SavedWindow saved;
        DWORD value = 0;
        if (DwmGetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &value, sizeof(value)) == S_OK) {
            saved.hasBackdrop = true;
            saved.backdrop = value;
        }
        if (DwmGetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &value, sizeof(value)) == S_OK) {
            saved.hasCorner = true;
            saved.corner = value;
        }
        BOOL oldDark = FALSE;
        if (DwmGetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &oldDark, sizeof(oldDark)) == S_OK) {
            saved.hasDark = true;
            saved.dark = oldDark;
        }
        COLORREF oldBorder = 0;
        if (DwmGetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, &oldBorder, sizeof(oldBorder)) == S_OK) {
            saved.hasBorder = true;
            saved.border = oldBorder;
        }
        g_savedWindows.emplace(hwnd, saved);
    }

    bool ok = true;
    const bool dark = theme.explorer.darkTitleExplicit
                          ? theme.explorer.darkTitle
                          : UseDarkTheme(theme.themeMode);
    const DWORD backdrop = theme.explorer.backdrop == "mica"      ? DWMSBT_MAINWINDOW
                           : theme.explorer.backdrop == "tabbed" ? DWMSBT_TABBEDWINDOW
                           : theme.explorer.backdrop == "none"   ? DWMSBT_NONE
                                                                  : DWMSBT_TRANSIENTWINDOW;

    // On Windows 11 22H2+/26H2, SetWindowCompositionAttribute(4) makes the
    // Explorer client area see-through and hurts file list readability while
    // leaving the WinUI title/tab chrome opaque. Always clear legacy accent
    // blur and use native DWM system backdrop instead.
    SetWindowAccent(hwnd, 0, 0);
    if (DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &backdrop, sizeof(backdrop)) != S_OK) {
        ok = false;
    }

    DWORD corner = theme.explorer.cornerRadius > 0 ? DWMWCP_ROUND : DWMWCP_DONOTROUND;
    if (DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &corner, sizeof(corner)) != S_OK) {
        ok = false;
    }

    BOOL darkValue = dark ? TRUE : FALSE;
    if (DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &darkValue, sizeof(darkValue)) != S_OK) {
        ok = false;
    }

    COLORREF border = 0xFFFFFFFE;
    if (theme.explorer.rimAlpha > 0.0) {
        const double factor = std::clamp(theme.explorer.rimAlpha, 0.0, 1.0);
        const int base = dark ? 24 : 220;
        const int edge = dark ? 150 : 120;
        const int c = static_cast<int>(base + (edge - base) * factor * 0.6);
        border = RGB(c, c, std::min(255, c + (dark ? 12 : 0)));
    }
    if (DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, &border, sizeof(border)) != S_OK) {
        ok = false;
    }
    return ok;
}

bool IsFileWindow(HWND hwnd, DWORD currentPid) {
    DWORD pid = 0;
    if (!GetWindowThreadProcessId(hwnd, &pid) || pid != currentPid) return false;
    if (!IsWindowVisible(hwnd)) return false;
    wchar_t className[64]{};
    if (GetClassNameW(hwnd, className, ARRAYSIZE(className)) == 0) return false;
    return _wcsicmp(className, L"CabinetWClass") == 0;
}

bool ApplyAllWindows(const Theme& theme, DWORD currentPid) {
    PruneClosedWindows();
    struct Ctx {
        const Theme* theme;
        DWORD pid;
        int attempted;
        int failed;
    } ctx{&theme, currentPid, 0, 0};
    EnumWindows([](HWND hwnd, LPARAM lParam) -> BOOL {
        auto* context = reinterpret_cast<Ctx*>(lParam);
        if (!IsFileWindow(hwnd, context->pid)) return TRUE;
        context->attempted++;
        if (!ApplyToWindow(hwnd, *context->theme)) context->failed++;
        return TRUE;
    }, reinterpret_cast<LPARAM>(&ctx));
    int attempted = ctx.attempted;
    int failed = ctx.failed;
    if (attempted > 0 && failed == attempted) {
        g_consecutiveFailures++;
    } else {
        g_consecutiveFailures = 0;
    }
    if (attempted > 0 && g_consecutiveFailures >= static_cast<int>(kFailureThreshold)) {
        return false;
    }
    return true;
}

void RestoreAllWindows() {
    for (auto& [hwnd, saved] : g_savedWindows) {
        if (!IsWindow(hwnd)) continue;
        if (saved.hasBackdrop) DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &saved.backdrop, sizeof(saved.backdrop));
        if (saved.hasCorner) DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &saved.corner, sizeof(saved.corner));
        if (saved.hasDark) DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &saved.dark, sizeof(saved.dark));
        if (saved.hasBorder) DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, &saved.border, sizeof(saved.border));
        SetWindowAccent(hwnd, 0, 0);
    }
    g_savedWindows.clear();
    g_consecutiveFailures = 0;
    g_restoreNeeded = false;
}

// ---- Theme polling -------------------------------------------------------

bool g_themeKnown = false;
bool g_themeValid = false;
bool g_themeMissing = false;
Theme g_theme;
unsigned long long g_lastAppliedRevision = 0;
std::string g_themeError;
FILETIME g_lastMtime{};
DWORD g_lastSize = 0;
uint64_t g_lastHash = 0;

uint64_t HashBytes(const std::string& content) {
    uint64_t hash = 1469598103934665603ULL;
    for (unsigned char c : content) {
        hash ^= c;
        hash *= 1099511628211ULL;
    }
    return hash;
}

void PollTheme(bool forceRead) {
    WIN32_FILE_ATTRIBUTE_DATA attributes{};
    if (!GetFileAttributesExW(g_themePath.c_str(), GetFileExInfoStandard, &attributes)) {
        if (!g_themeMissing || g_themeValid) {
            g_themeMissing = true;
            g_themeKnown = true;
            g_themeValid = false;
            g_themeError.clear();
            g_lastHash = 0;
        }
        return;
    }
    bool changed = forceRead || !g_themeKnown || g_themeMissing ||
                   attributes.ftLastWriteTime.dwLowDateTime != g_lastMtime.dwLowDateTime ||
                   attributes.ftLastWriteTime.dwHighDateTime != g_lastMtime.dwHighDateTime ||
                   attributes.nFileSizeLow != g_lastSize;
    if (!changed) return;

    g_lastMtime = attributes.ftLastWriteTime;
    g_lastSize = attributes.nFileSizeLow;
    std::string content;
    DWORD readError = ERROR_SUCCESS;
    if (!ReadWholeFile(g_themePath, content, readError)) {
        g_themeKnown = true;
        g_themeValid = false;
        g_themeMissing = readError == ERROR_FILE_NOT_FOUND || readError == ERROR_PATH_NOT_FOUND;
        g_themeError = g_themeMissing ? "" : "theme-read-failed:" + std::to_string(readError);
        g_lastHash = 0;
        return;
    }
    uint64_t hash = HashBytes(content);
    if (g_themeKnown && !g_themeMissing && hash == g_lastHash) return;
    g_lastHash = hash;
    g_themeMissing = false;
    g_themeKnown = true;

    JsonValue root;
    std::string parseError;
    JsonParser parser(content);
    if (!parser.Parse(root, parseError)) {
        g_themeValid = false;
        g_themeError = "theme-json:" + parseError;
        return;
    }
    Theme parsed;
    if (!ParseTheme(root, parsed, parseError)) {
        g_themeValid = false;
        g_themeError = parseError;
        return;
    }
    g_theme = std::move(parsed);
    g_themeValid = true;
    g_themeError.clear();
}

void WorkerMain() {
    ULONGLONG lastPoll = 0;
    ULONGLONG lastHeartbeat = 0;
    while (!g_stop.load()) {
        ULONGLONG now = GetTickCount64();
        if (now - lastPoll >= static_cast<ULONGLONG>(kPollMs)) {
            lastPoll = now;
            if (!g_buildSupported) {
                if (g_restoreNeeded) RestoreAllWindows();
                SetState("unsupported-build", "", 0);
            } else {
                PollTheme(false);
                if (g_themeMissing) {
                    if (g_restoreNeeded) RestoreAllWindows();
                    g_lastAppliedRevision = 0;
                    SetState("no-theme", "", 0);
                } else if (g_themeKnown && ShouldFallbackNative(g_theme)) {
                    if (g_restoreNeeded) RestoreAllWindows();
                    g_lastAppliedRevision = 0;
                    SetState("disabled", "", 0);
                } else if (!g_themeValid) {
                    // Keep the last successfully applied style on a malformed
                    // or unsupported theme; only the heartbeat reports the error.
                    SetState("error", g_themeError.empty() ? "invalid-theme" : g_themeError,
                             g_lastAppliedRevision);
                } else if (!g_theme.enabled || !g_theme.explorer.enabled) {
                    if (g_restoreNeeded) RestoreAllWindows();
                    g_lastAppliedRevision = 0;
                    SetState("disabled", "", g_theme.revision);
                } else {
                    bool ok = ApplyAllWindows(g_theme, GetCurrentProcessId());
                    g_restoreNeeded = true;
                    if (ok) {
                        g_lastAppliedRevision = g_theme.revision;
                        SetState("active", "", g_theme.revision);
                    } else {
                        SetState("error", "dwm-apply-failed", g_lastAppliedRevision);
                    }
                }
            }
        }

        if (g_stateVersion.load() != g_writtenVersion.load() ||
            now - lastHeartbeat >= static_cast<ULONGLONG>(kHeartbeatMs)) {
            std::string writeError;
            WriteStatus(writeError);
            lastHeartbeat = now;
        }
        Sleep(100);
    }
}

}  // namespace

BOOL Wh_ModInit() {
    Wh_Log(L"DewDock Explorer init");
    g_startedAt = IsoNow();
    g_build = GetWindowsBuild();
    g_buildSupported = IsSupportedBuild(g_build);
    if (!EnsureDataDir(g_dataDir, g_themePath, g_statusPath)) {
        Wh_Log(L"DewDock Explorer: cannot locate AppData");
        return FALSE;
    }
    SetState(g_buildSupported ? "no-theme" : "unsupported-build", "", 0);
    g_stop.store(false);
    g_worker = std::thread(WorkerMain);
    Wh_Log(L"DewDock Explorer worker started (build %lu, supported=%d)", g_build, g_buildSupported);
    return TRUE;
}

void Wh_ModUninit() {
    Wh_Log(L"DewDock Explorer uninit");
    g_stop.store(true);
    if (g_worker.joinable()) g_worker.join();
    RestoreAllWindows();
    std::string writeError;
    SetState("disabled", "mod-unloaded", 0);
    WriteStatus(writeError);
}

void Wh_ModSettingsChanged() {
    Wh_Log(L"DewDock Explorer settings changed");
}