// ==WindhawkMod==
// @id              dewdock-start-menu
// @name            DewDock Start Menu
// @description     Applies DewDock window-level styling to the Windows 11 Start menu and reports status
// @version         0.1.0
// @author          DewDock
// @include         StartMenuExperienceHost.exe
// @include         SearchHost.exe
// @architecture    x86-64
// @compilerOptions -lole32 -loleaut32 -lruntimeobject -lshell32 -luuid
// ==/WindhawkMod==

// ==WindhawkModReadme==
/*
# DewDock Start Menu

Window-level integration for DewDock. It reads
`%APPDATA%\glass-dock\windhawk\theme.json` and styles only the main Start
panel. Search flyouts, pinned/recommended sub-controls, the taskbar and the
desktop are never modified.

The mod writes `status-start-menu.json` next to `theme.json`. It does not write
`theme.json`, install Windhawk, or change any Windhawk settings.
*/
// ==/WindhawkModReadme==

#ifndef NOMINMAX
#define NOMINMAX
#endif

#include <windows.h>
#include <shlobj.h>
#include <shlwapi.h>

#undef GetCurrentTime

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.UI.h>
#include <winrt/Windows.UI.Xaml.h>
#include <winrt/Windows.UI.Xaml.Controls.h>
#include <winrt/Windows.UI.Xaml.Media.h>
#include <winrt/base.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace wux = winrt::Windows::UI::Xaml;
namespace wuxc = winrt::Windows::UI::Xaml::Controls;
namespace wuxm = winrt::Windows::UI::Xaml::Media;
namespace wu = winrt::Windows::UI;

namespace {

constexpr wchar_t kModVersion[] = L"0.1.0";
constexpr wchar_t kTargetFile[] = L"status-start-menu.json";
constexpr const char* kTargetName = "startMenu";
constexpr const char* kThemeSchema = "dewdock.windhawk-theme";
constexpr int kThemeVersion = 1;
constexpr DWORD kSupportedBuilds[] = {26100, 26200, 26300};
constexpr int kPollMs = 1000;
constexpr int kHeartbeatMs = 30000;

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

struct StartBackground {
    std::string mode = "acrylic";
    std::string tint = "#10121A";
    double darkAlpha = 0.62;
    double lightAlpha = 0.68;
    double blurPx = 22;
};

struct StartPanel {
    int cornerRadius = 16;
    double borderAlpha = 0.56;
    bool showBorder = true;
};

struct StartStyle {
    bool enabled = true;
    StartBackground background;
    StartPanel panel;
};

struct Theme {
    bool enabled = false;
    unsigned long long revision = 0;
    std::string themeMode = "auto";
    bool respectHighContrast = true;
    bool respectReducedTransparency = true;
    StartStyle startMenu;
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

    const JsonValue* targets = root.Find("targets");
    const JsonValue* start = targets ? targets->Find("startMenu") : nullptr;
    const JsonValue* background = start ? start->Find("background") : nullptr;
    const JsonValue* panel = start ? start->Find("panel") : nullptr;

    theme.startMenu.enabled = GetBool(start, "enabled", true);
    theme.startMenu.background.mode = GetString(background, "mode", "acrylic");
    theme.startMenu.background.tint = GetString(background, "tint", "#10121A");
    theme.startMenu.background.darkAlpha =
        ClampNumber(GetNumber(background, "darkAlpha", 0.62), 0.0, 1.0, 0.62);
    theme.startMenu.background.lightAlpha =
        ClampNumber(GetNumber(background, "lightAlpha", 0.68), 0.0, 1.0, 0.68);
    theme.startMenu.background.blurPx =
        ClampNumber(GetNumber(background, "blurPx", 22), 0.0, 100.0, 22);
    theme.startMenu.panel.cornerRadius =
        ClampInt(static_cast<int>(GetNumber(panel, "cornerRadius", 16)), 0, 60, 16);
    theme.startMenu.panel.borderAlpha =
        ClampNumber(GetNumber(panel, "borderAlpha", 0.56), 0.0, 1.0, 0.56);
    theme.startMenu.panel.showBorder = GetBool(panel, "showBorder", true);
    return true;
}

// ---- Small Win32 helpers -------------------------------------------------

std::string WideToUtf8(const std::wstring& value) {
    if (value.empty()) return {};
    int size = WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()),
                                   nullptr, 0, nullptr, nullptr);
    if (size <= 0) return {};
    std::string result(static_cast<size_t>(size), '\0');
    WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()),
                        result.data(), size, nullptr, nullptr);
    return result;
}

std::string IsoNow() {
    SYSTEMTIME st{};
    GetSystemTime(&st);
    char buffer[48];
    std::snprintf(buffer, sizeof(buffer), "%04u-%02u-%02uT%02u:%02u:%02u.%03uZ",
                  st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond,
                  st.wMilliseconds);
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

bool EnsureDataDir(std::wstring& dataDir, std::wstring& themePath,
                   std::wstring& statusPath) {
    PWSTR appData = nullptr;
    HRESULT hr = SHGetKnownFolderPath(FOLDERID_RoamingAppData, KF_FLAG_DEFAULT,
                                      nullptr, &appData);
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
    if (!GetFileSizeEx(file, &size) || size.QuadPart < 0 ||
        size.QuadPart > 4 * 1024 * 1024) {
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

bool AtomicWriteFile(const std::wstring& path, const std::string& content,
                     DWORD& errorCode) {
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
        if (MoveFileExW(temp.c_str(), path.c_str(),
                        MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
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
                  "\"target\":\"%s\",\"modVersion\":\"%s\",\"build\":%lu,"
                  "\"pid\":%lu,\"startedAt\":\"%s\",\"lastSeenAt\":\"%s\","
                  "\"appliedRevision\":%llu,\"state\":\"%s\",\"error\":\"%s\"}",
                  kTargetName, WideToUtf8(kModVersion).c_str(),
                  static_cast<unsigned long>(g_build),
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

// ---- Color and accessibility helpers ------------------------------------

struct Rgb {
    unsigned char r = 0;
    unsigned char g = 0;
    unsigned char b = 0;
};

bool ParseHexRgb(const std::string& text, Rgb& out) {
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
    out.r = static_cast<unsigned char>((value >> 16) & 0xff);
    out.g = static_cast<unsigned char>((value >> 8) & 0xff);
    out.b = static_cast<unsigned char>(value & 0xff);
    return true;
}

bool UseDarkTheme(const std::string& themeMode) {
    if (themeMode == "dark") return true;
    if (themeMode == "light") return false;
    HKEY key = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER,
                      L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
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
    if (RegOpenKeyExW(HKEY_CURRENT_USER,
                      L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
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

// ---- Start panel styling -------------------------------------------------

struct SavedPanel {
    bool valid = false;
    wuxc::Border panel{nullptr};
    wuxm::Brush background{nullptr};
    wuxm::Brush borderBrush{nullptr};
    wux::Thickness borderThickness{};
    wux::CornerRadius cornerRadius{};
};

SavedPanel g_savedPanel;
unsigned long long g_appliedRevision = 0;
bool g_appliedDark = false;
int g_appliedCorner = -1;
bool g_appliedShowBorder = false;
double g_appliedBorderAlpha = -1;
std::string g_appliedMode;

wux::DependencyObject FindDescendantByName(const wux::DependencyObject& root,
                                           std::wstring_view name, int maxDepth) {
    if (!root || maxDepth < 0) return nullptr;
    auto element = root.try_as<wux::FrameworkElement>();
    if (element) {
        std::wstring_view elementName(element.Name().c_str(), element.Name().size());
        if (elementName == name) return root;
    }
    int count = wuxm::VisualTreeHelper::GetChildrenCount(root);
    for (int i = 0; i < count; ++i) {
        auto child = wuxm::VisualTreeHelper::GetChild(root, i);
        auto found = FindDescendantByName(child, name, maxDepth - 1);
        if (found) return found;
    }
    return nullptr;
}

wuxc::Border FindStartPanel() {
    auto window = wux::Window::Current();
    auto content = window.Content();
    if (!content) return nullptr;

    auto mainMenu = FindDescendantByName(content, L"MainMenu", 12);
    if (!mainMenu) mainMenu = FindDescendantByName(content, L"RootContent", 12);
    if (!mainMenu) return nullptr;

    auto borderObject = FindDescendantByName(mainMenu, L"AcrylicBorder", 16);
    auto border = borderObject.try_as<wuxc::Border>();
    if (!border) return nullptr;
    if (border.ActualWidth() < 400 || border.ActualHeight() < 350) return nullptr;
    return border;
}

void RestorePanelLocked() {
    if (!g_savedPanel.valid) return;
    try {
        auto panel = g_savedPanel.panel;
        if (panel) {
            panel.Background(g_savedPanel.background);
            panel.BorderBrush(g_savedPanel.borderBrush);
            panel.BorderThickness(g_savedPanel.borderThickness);
            panel.CornerRadius(g_savedPanel.cornerRadius);
        }
    } catch (...) {
    }
    g_savedPanel = SavedPanel{};
    g_appliedRevision = 0;
    g_appliedCorner = -1;
    g_appliedBorderAlpha = -1;
    g_appliedMode.clear();
}

wu::Color MakeColor(const Rgb& rgb, double alpha) {
    wu::Color color{};
    color.A = static_cast<unsigned char>(
        std::lround(std::max(0.0, std::min(1.0, alpha)) * 255.0));
    color.R = rgb.r;
    color.G = rgb.g;
    color.B = rgb.b;
    return color;
}

void ApplyPanelLocked(wuxc::Border border, const Theme& theme) {
    if (g_savedPanel.valid && g_savedPanel.panel != border) {
        RestorePanelLocked();
    }
    if (!g_savedPanel.valid || g_savedPanel.panel != border) {
        g_savedPanel = SavedPanel{};
        g_savedPanel.panel = border;
        g_savedPanel.background = border.Background();
        g_savedPanel.borderBrush = border.BorderBrush();
        g_savedPanel.borderThickness = border.BorderThickness();
        g_savedPanel.cornerRadius = border.CornerRadius();
        g_savedPanel.valid = true;
        g_appliedRevision = 0;
        g_appliedCorner = -1;
        g_appliedBorderAlpha = -1;
        g_appliedMode.clear();
    }

    const StartStyle& style = theme.startMenu;
    const std::string& mode = style.background.mode;
    const bool dark = UseDarkTheme(theme.themeMode);
    const double alpha = dark ? style.background.darkAlpha : style.background.lightAlpha;

    if (g_appliedRevision == theme.revision && g_appliedDark == dark &&
        g_appliedCorner == style.panel.cornerRadius &&
        g_appliedShowBorder == style.panel.showBorder &&
        g_appliedBorderAlpha == style.panel.borderAlpha &&
        g_appliedMode == mode) {
        return;
    }

    Rgb rgb;
    if (!ParseHexRgb(style.background.tint, rgb)) {
        ParseHexRgb("#10121A", rgb);
    }

    if (mode == "none") {
        border.Background(g_savedPanel.background);
    } else if (mode == "solid") {
        border.Background(wuxm::SolidColorBrush(MakeColor(rgb, alpha)));
    } else {
        wuxm::AcrylicBrush brush;
        const Rgb tintRgb = dark ? rgb : Rgb{248, 250, 255};
        brush.TintColor(MakeColor(tintRgb, 1.0));
        brush.TintOpacity(static_cast<float>(std::clamp(alpha, 0.15, 0.85)));
        // Lower WinUI's default high luminosity opacity so the desktop wallpaper
        // actually shows through as translucent glass instead of a flat dark slab.
        brush.TintLuminosityOpacity(static_cast<float>(std::clamp(alpha * 0.65, 0.12, 0.72)));
        brush.AlwaysUseFallback(false);
        brush.BackgroundSource(wuxm::AcrylicBackgroundSource::HostBackdrop);
        brush.FallbackColor(MakeColor(tintRgb, 1.0));
        border.Background(brush);
    }

    if (style.panel.showBorder && style.panel.borderAlpha > 0) {
        const Rgb rimRgb = dark ? Rgb{255, 255, 255} : Rgb{30, 41, 59};
        const double rimAlpha = std::clamp(style.panel.borderAlpha * (dark ? 0.36 : 0.2), 0.06, 0.45);
        border.BorderBrush(wuxm::SolidColorBrush(MakeColor(rimRgb, rimAlpha)));
        wux::Thickness thickness{};
        thickness.Left = thickness.Top = thickness.Right = thickness.Bottom = 1.0;
        border.BorderThickness(thickness);
    } else {
        border.BorderBrush(nullptr);
        border.BorderThickness(wux::Thickness{});
    }

    const double radius = static_cast<double>(style.panel.cornerRadius);
    wux::CornerRadius corner{};
    corner.TopLeft = radius;
    corner.TopRight = radius;
    corner.BottomRight = radius;
    corner.BottomLeft = radius;
    border.CornerRadius(corner);

    g_appliedRevision = theme.revision;
    g_appliedDark = dark;
    g_appliedCorner = style.panel.cornerRadius;
    g_appliedShowBorder = style.panel.showBorder;
    g_appliedBorderAlpha = style.panel.borderAlpha;
    g_appliedMode = mode;
}

struct ApplyRequest {
    const Theme* theme = nullptr;
    bool found = false;
    bool applied = false;
    std::string error;
};

void WINAPI ApplyOnUIThread(PVOID parameter) {
    auto* request = static_cast<ApplyRequest*>(parameter);
    try {
        auto border = FindStartPanel();
        if (!border) return;
        request->found = true;
        ApplyPanelLocked(border, *request->theme);
        request->applied = true;
    } catch (const winrt::hresult_error&) {
        request->error = "xaml-apply-failed";
        Wh_Log(L"DewDock Start: XAML apply failed");
    } catch (...) {
        request->error = "xaml-apply-failed";
        Wh_Log(L"DewDock Start: XAML apply failed");
    }
}

void WINAPI RestoreOnUIThread(PVOID) {
    try {
        RestorePanelLocked();
    } catch (...) {
        Wh_Log(L"DewDock Start: XAML restore failed");
    }
}

// ---- Window-thread dispatch ---------------------------------------------

using RunFromWindowThreadProc = void(WINAPI*)(PVOID);

bool RunFromWindowThread(HWND hwnd, RunFromWindowThreadProc proc, PVOID parameter) {
    static const UINT registeredMessage =
        RegisterWindowMessageW(L"Windhawk_RunFromWindowThread_" WH_MOD_ID);

    struct Param {
        RunFromWindowThreadProc proc;
        PVOID parameter;
    };

    DWORD threadId = GetWindowThreadProcessId(hwnd, nullptr);
    if (threadId == 0) return false;
    if (threadId == GetCurrentThreadId()) {
        proc(parameter);
        return true;
    }

    HHOOK hook = SetWindowsHookExW(
        WH_CALLWNDPROC,
        [](int code, WPARAM wParam, LPARAM lParam) -> LRESULT {
            if (code == HC_ACTION) {
                const auto* cwp = reinterpret_cast<const CWPSTRUCT*>(lParam);
                if (cwp->message == registeredMessage) {
                    auto* param = reinterpret_cast<Param*>(cwp->lParam);
                    param->proc(param->parameter);
                }
            }
            return CallNextHookEx(nullptr, code, wParam, lParam);
        },
        nullptr, threadId);
    if (!hook) return false;

    Param param{proc, parameter};
    SendMessageW(hwnd, registeredMessage, 0, reinterpret_cast<LPARAM>(&param));
    UnhookWindowsHookEx(hook);
    return true;
}

std::vector<HWND> CollectCoreWindows(bool visibleOnly) {
    struct Context {
        std::vector<HWND>* windows;
        bool visibleOnly;
    };
    std::vector<HWND> windows;
    Context context{&windows, visibleOnly};
    EnumWindows(
        [](HWND hwnd, LPARAM lParam) -> BOOL {
            auto* ctx = reinterpret_cast<Context*>(lParam);
            DWORD processId = 0;
            if (!GetWindowThreadProcessId(hwnd, &processId) ||
                processId != GetCurrentProcessId()) {
                return TRUE;
            }
            if (ctx->visibleOnly && !IsWindowVisible(hwnd)) return TRUE;
            wchar_t className[64];
            if (!GetClassNameW(hwnd, className, ARRAYSIZE(className))) return TRUE;
            if (_wcsicmp(className, L"Windows.UI.Core.CoreWindow") == 0) {
                ctx->windows->push_back(hwnd);
            }
            return TRUE;
        },
        reinterpret_cast<LPARAM>(&context));
    return windows;
}

bool RestoreStart(bool visibleOnly) {
    auto windows = CollectCoreWindows(visibleOnly);
    bool dispatched = false;
    for (HWND hwnd : windows) {
        if (RunFromWindowThread(hwnd, RestoreOnUIThread, nullptr)) {
            dispatched = true;
        }
    }
    return dispatched;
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
bool g_restoreNeeded = false;
bool g_canWriteStatus = false;
bool g_visibleCoreWindow = false;
bool g_statusDirty = false;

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
        g_themeMissing = readError == ERROR_FILE_NOT_FOUND ||
                         readError == ERROR_PATH_NOT_FOUND;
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
            auto visibleWindows = CollectCoreWindows(true);
            bool hasVisible = !visibleWindows.empty();
            g_visibleCoreWindow = hasVisible;
            if (!g_buildSupported) {
                if (g_restoreNeeded && RestoreStart(true)) {
                    g_restoreNeeded = false;
                    g_statusDirty = true;
                }
                SetState("unsupported-build", "", 0);
            } else {
                PollTheme(false);
                if (g_themeMissing) {
                    if (g_restoreNeeded && RestoreStart(true)) {
                        g_restoreNeeded = false;
                        g_statusDirty = true;
                    }
                    g_lastAppliedRevision = 0;
                    SetState("no-theme", "", 0);
                } else if (g_themeKnown && ShouldFallbackNative(g_theme)) {
                    if (g_restoreNeeded && RestoreStart(true)) {
                        g_restoreNeeded = false;
                        g_statusDirty = true;
                    }
                    g_lastAppliedRevision = 0;
                    SetState("disabled", "", 0);
                } else if (!g_themeValid) {
                    SetState("error",
                             g_themeError.empty() ? "invalid-theme" : g_themeError,
                             g_lastAppliedRevision);
                } else if (!g_theme.enabled || !g_theme.startMenu.enabled) {
                    if (g_restoreNeeded && RestoreStart(true)) {
                        g_restoreNeeded = false;
                        g_statusDirty = true;
                    }
                    g_lastAppliedRevision = 0;
                    SetState("disabled", "", g_theme.revision);
                } else if (hasVisible) {
                    ApplyRequest request;
                    request.theme = &g_theme;
                    for (HWND hwnd : visibleWindows) {
                        if (!RunFromWindowThread(hwnd, ApplyOnUIThread, &request)) continue;
                        if (request.found) break;
                    }
                    if (request.applied) {
                        g_canWriteStatus = true;
                        g_restoreNeeded = true;
                        g_lastAppliedRevision = g_theme.revision;
                        g_statusDirty = true;
                        SetState("active", "", g_theme.revision);
                    } else if (request.found && !request.error.empty()) {
                        g_statusDirty = true;
                        SetState("error", request.error, g_lastAppliedRevision);
                    } else if (!g_canWriteStatus) {
                        SetState("pending", "", g_lastAppliedRevision);
                    }
                }
            }
        }

        // Only the process currently owning a visible Start CoreWindow should
        // emit periodic heartbeats or state transitions, preventing an idle
        // StartMenuExperienceHost / SearchHost instance from clobbering the
        // active owner's status-start-menu.json.
        bool stateChanged = g_stateVersion.load() != g_writtenVersion.load();
        bool shouldWrite = (g_visibleCoreWindow && (stateChanged ||
                            now - lastHeartbeat >= static_cast<ULONGLONG>(kHeartbeatMs))) ||
                           (g_statusDirty && stateChanged);
        if (shouldWrite) {
            std::string writeError;
            WriteStatus(writeError);
            g_statusDirty = false;
            lastHeartbeat = now;
        }
        Sleep(100);
    }
}

}  // namespace

BOOL Wh_ModInit() {
    Wh_Log(L"DewDock Start Menu init");
    g_startedAt = IsoNow();
    g_build = GetWindowsBuild();
    g_buildSupported = IsSupportedBuild(g_build);
    if (!EnsureDataDir(g_dataDir, g_themePath, g_statusPath)) {
        Wh_Log(L"DewDock Start Menu: cannot locate AppData");
        return FALSE;
    }
    SetState(g_buildSupported ? "no-theme" : "unsupported-build", "", 0);
    g_stop.store(false);
    g_worker = std::thread(WorkerMain);
    Wh_Log(L"DewDock Start Menu worker started (build %lu, supported=%d)",
           g_build, g_buildSupported);
    return TRUE;
}

void Wh_ModUninit() {
    Wh_Log(L"DewDock Start Menu uninit");
    g_stop.store(true);
    if (g_worker.joinable()) g_worker.join();
    // Try to restore even when Start is hidden; a suspended Start thread can
    // delay unload until the menu is next opened.
    RestoreStart(false);
    SetState("disabled", "mod-unloaded", 0);
    if (g_visibleCoreWindow || g_canWriteStatus) {
        std::string writeError;
        WriteStatus(writeError);
    }
}

void Wh_ModSettingsChanged() {
    Wh_Log(L"DewDock Start Menu settings changed");
}