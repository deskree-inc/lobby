// lobby-bridge.exe: the bridge on Windows (ADR 0106), the twin of the bash script in src/main/connector/bridge.ts. An
// agent starts it as its `lobby` MCP server, on standard input and output, one JSON object per line. It answers the
// opening exchange, ping and tools/list itself, so a session that starts while Lobby is closed stays connected, and it
// passes each tools/call to Lobby at the address in the connector-address file beside it, read at each call. The tool
// list is the lobby-bridge-tools.json file beside it, which Lobby writes. The program holds no address, port or secret,
// takes no arguments, starts nothing and writes no file. It is built with no console, so none ever shows.
#ifndef UNICODE
#define UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winhttp.h>
#include <cstring>
#include <string>

namespace {

const char DOWN[] = "\"result\":{\"isError\":true,\"content\":[{\"type\":\"text\",\"text\":\"Lobby is not running or not reachable\"}]}";
const char DEFAULT_PROTOCOL[] = "2025-11-25";                  // as bridge.ts's
const DWORD CONNECT_MS = 2000;
const DWORD ANSWER_MS = 3720000;                               // just over the hour a waiting tool may take (ADR 0068)
const size_t FILE_MAX = 64u << 20;                             // more than Lobby ever writes or answers

// Reads one JSON-RPC line, by the same rules as bridge.ts's SCANNER: the whole line must be one JSON object, and id,
// method and params.protocolVersion are taken from their own level only. A top level that repeats the method, or has a
// key written with an escape, could be read otherwise by Lobby's server, so it is `invalid` and never relayed; one that
// repeats the id, or has none that is a string or a number, gets no answer at all.
class Message {
 public:
  bool whole = false;                                          // the line is one JSON object and nothing else
  bool answered = false;                                       // it has an id to answer to
  bool invalid = false;
  std::string id;                                              // as written, quotes included
  std::string method;                                          // as written, without its quotes; empty when not a string
  std::string protocol;

  explicit Message(const std::string& line) : s(line) {
    skip();
    if (at() != '{') return;
    value(0, false);
    skip();
    if (bad || p < s.size()) return;
    whole = true;
    if (ids != 1 || !(id[0] == '"' || id[0] == '-' || digit(id[0]))) return;
    answered = true;
    invalid = methods > 1 || odd;
  }

 private:
  const std::string& s;
  size_t p = 0;
  bool bad = false, odd = false;
  int ids = 0, methods = 0;

  int at() const { return p < s.size() ? static_cast<unsigned char>(s[p]) : -1; }
  static bool digit(int c) { return c >= '0' && c <= '9'; }
  static bool hex(int c) { return digit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }
  void skip() { while (at() == ' ' || at() == '\t' || at() == '\r') p++; }
  void digits() {
    if (!digit(at())) { bad = true; return; }
    while (digit(at())) p++;
  }
  void word(const char* w) {
    const size_t n = std::strlen(w);
    if (s.compare(p, n, w) != 0) { bad = true; return; }
    p += n;
  }
  void string() {
    for (p++; p < s.size(); p++) {
      const int c = at();
      if (c == '"') { p++; return; }
      if (c < 0x20) break;
      if (c != '\\') continue;
      p++;
      if (at() == 'u') {
        for (int k = 0; k < 4; k++) { p++; if (!hex(at())) { bad = true; return; } }
      } else if (at() <= 0 || std::strchr("\"\\/bfnrt", at()) == nullptr) {
        break;
      }
    }
    bad = true;
  }
  void number() {
    if (at() == '-') p++;
    if (at() == '0') p++; else digits();
    if (!bad && at() == '.') { p++; digits(); }
    if (!bad && (at() == 'e' || at() == 'E')) {
      p++;
      if (at() == '+' || at() == '-') p++;
      digits();
    }
  }
  void value(int depth, bool params) {
    skip();
    if (depth > 256) { bad = true; return; }
    switch (at()) {
      case '{': object(depth + 1, params); break;
      case '[': array(depth + 1); break;
      case '"': string(); break;
      case 't': word("true"); break;
      case 'f': word("false"); break;
      case 'n': word("null"); break;
      default: number();
    }
  }
  // After a member or an item: true to read the next one.
  bool more(char close) {
    skip();
    if (at() == ',') { p++; return true; }
    if (at() == close) p++; else bad = true;
    return false;
  }
  void array(int depth) {
    p++;
    skip();
    if (at() == ']') { p++; return; }
    do { value(depth, false); } while (!bad && more(']'));
  }
  void object(int depth, bool params) {
    p++;
    skip();
    if (at() == '}') { p++; return; }
    do {
      skip();
      if (at() != '"') { bad = true; return; }
      const size_t k = p + 1;
      string();
      if (bad) return;
      const std::string key = s.substr(k, p - 1 - k);
      skip();
      if (at() != ':') { bad = true; return; }
      p++;
      skip();
      const size_t v = p;
      value(depth, depth == 1 && key == "params");
      if (bad) return;
      const auto text = [&] { return s[v] == '"' ? s.substr(v + 1, p - v - 2) : std::string(); };
      if (depth == 1) {
        if (key == "id") { id = s.substr(v, p - v); ids++; }
        if (key == "method") { method = text(); methods++; }
        if (key.find('\\') != std::string::npos) odd = true;
      }
      if (depth == 2 && params && key == "protocolVersion") protocol = text();
    } while (more('}'));
  }
};

// The folder this program is in, where Lobby keeps the two files.
std::wstring folder() {
  std::wstring path(32768, L'\0');
  path.resize(GetModuleFileNameW(nullptr, &path[0], static_cast<DWORD>(path.size())));
  return path.substr(0, path.find_last_of(L'\\') + 1);
}

// The whole file, or nothing. Lobby replaces these files as they are read, so sharing is as wide as it goes, and a file
// that is there but can't be opened just now is tried again for half a second.
std::string contents(const wchar_t* name) {
  const std::wstring path = folder() + name;
  HANDLE file = INVALID_HANDLE_VALUE;
  for (int tries = 0; tries < 25; tries++) {
    file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file != INVALID_HANDLE_VALUE || GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND) break;
    Sleep(20);
  }
  if (file == INVALID_HANDLE_VALUE) return "";
  std::string text;
  char part[65536];
  DWORD got = 0;
  bool whole = false;
  while (ReadFile(file, part, sizeof part, &got, nullptr)) {
    if (got == 0) { whole = true; break; }
    text.append(part, got);
    if (text.size() > FILE_MAX) break;
  }
  CloseHandle(file);
  if (!whole) return "";
  while (!text.empty() && (text.back() == '\n' || text.back() == '\r')) text.pop_back();
  return text;
}

// One line that is one JSON object: an answer that was cut short is not.
bool oneObject(const std::string& text) {
  return text.find_first_of("\r\n") == std::string::npos && Message(text).whole;
}

// Lobby's own address and nothing else: http://127.0.0.1:<port>/mcp/<64 hex characters>.
bool readAddress(const std::string& text, INTERNET_PORT& port, std::wstring& path) {
  const std::string start = "http://127.0.0.1:";
  if (text.compare(0, start.size(), start) != 0) return false;
  size_t i = start.size();
  unsigned long number = 0;
  for (; i < text.size() && text[i] >= '0' && text[i] <= '9' && number <= 65535; i++) number = number * 10 + (text[i] - '0');
  if (number < 1 || number > 65535) return false;
  const std::string rest = text.substr(i);
  if (rest.size() != 69 || rest.compare(0, 5, "/mcp/") != 0 || rest.find_first_not_of("0123456789abcdef", 5) != std::string::npos) return false;
  port = static_cast<INTERNET_PORT>(number);
  path.assign(rest.begin(), rest.end());
  return true;
}

struct Internet {
  HINTERNET h;
  explicit Internet(HINTERNET handle) : h(handle) {}
  ~Internet() { if (h != nullptr) WinHttpCloseHandle(h); }
  Internet(const Internet&) = delete;
  Internet& operator=(const Internet&) = delete;
};

// Lobby's one-line answer to the line, or nothing. No proxy, redirect, cookie or sign-in.
std::string relay(const std::string& line) {
  INTERNET_PORT port = 0;
  std::wstring path;
  if (!readAddress(contents(L"connector-address"), port, path)) return "";
  Internet session(WinHttpOpen(nullptr, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
  if (session.h == nullptr) return "";
  Internet connection(WinHttpConnect(session.h, L"127.0.0.1", port, 0));
  if (connection.h == nullptr) return "";
  const wchar_t* accept[] = {L"application/json", nullptr};
  Internet request(WinHttpOpenRequest(connection.h, L"POST", path.c_str(), nullptr, WINHTTP_NO_REFERER, accept, 0));
  if (request.h == nullptr) return "";
  DWORD off = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION | WINHTTP_DISABLE_KEEP_ALIVE;
  DWORD answer = ANSWER_MS;
  if (!WinHttpSetOption(request.h, WINHTTP_OPTION_DISABLE_FEATURE, &off, sizeof off)) return "";
  if (!WinHttpSetTimeouts(request.h, CONNECT_MS, CONNECT_MS, 30000, ANSWER_MS)) return "";
  // Without it WinHTTP gives up on a tool that waits for the person after 90 seconds.
  if (!WinHttpSetOption(request.h, WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT, &answer, sizeof answer)) return "";
  const DWORD size = static_cast<DWORD>(line.size());
  if (!WinHttpSendRequest(request.h, L"Content-Type: application/json\r\n", static_cast<DWORD>(-1), const_cast<char*>(line.data()), size, size, 0)) return "";
  if (!WinHttpReceiveResponse(request.h, nullptr)) return "";
  DWORD status = 0, length = sizeof status;
  if (!WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &status, &length, WINHTTP_NO_HEADER_INDEX) || status != 200) return "";
  std::string text;
  char part[65536];
  DWORD got = 0;
  do {
    if (!WinHttpReadData(request.h, part, sizeof part, &got)) return "";
    text.append(part, got);
    if (text.size() > FILE_MAX) return "";
  } while (got > 0);
  while (!text.empty() && text.back() == '\n') text.pop_back();
  return oneObject(text) ? text : "";
}

bool plainToken(const std::string& t) {
  return !t.empty() && t.find_first_not_of("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ._-") == std::string::npos;
}

// One line out. false once nobody reads it.
bool say(const std::string& line) {
  const std::string text = line + "\n";
  const HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  for (size_t sent = 0; sent < text.size();) {
    DWORD wrote = 0;
    const size_t left = text.size() - sent;
    if (!WriteFile(out, text.data() + sent, static_cast<DWORD>(left < 65536 ? left : 65536), &wrote, nullptr)) return false;
    sent += wrote;
  }
  return true;
}

bool answer(const std::string& line) {
  const Message m(line);
  if (!m.answered) return true;
  // The id as the request wrote it, then the rest of the message.
  const auto reply = [&](const std::string& rest) { return say("{\"jsonrpc\":\"2.0\",\"id\":" + m.id + "," + rest + "}"); };
  if (m.invalid) return reply("\"error\":{\"code\":-32600,\"message\":\"Invalid Request\"}");
  if (m.method == "initialize") {
    return reply("\"result\":{\"protocolVersion\":\"" + (plainToken(m.protocol) ? m.protocol : DEFAULT_PROTOCOL)
      + "\",\"capabilities\":{\"tools\":{}},\"serverInfo\":{\"name\":\"lobby\",\"version\":\"0.0.0\"}}");
  }
  if (m.method == "ping") return reply("\"result\":{}");
  if (m.method == "tools/list") {
    const std::string tools = contents(L"lobby-bridge-tools.json");
    return reply(oneObject(tools) ? "\"result\":" + tools : "\"error\":{\"code\":-32603,\"message\":\"Lobby's list of tools could not be read\"}");
  }
  if (m.method == "tools/call") {
    const std::string result = relay(line);
    return result.empty() ? reply(DOWN) : say(result);
  }
  return reply("\"error\":{\"code\":-32601,\"message\":\"Method not found\"}");
}

}  // namespace

int main() {
  const HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  std::string held;
  size_t looked = 0;                                           // of `held`, already known to hold no line's end
  char part[65536];
  DWORD got = 0;
  // The end of a pipe is an error, and nothing read is an agent that wrote nothing. A few of those in a row are taken for
  // the end all the same, as another kind of stream says it that way.
  const bool pipe = GetFileType(in) == FILE_TYPE_PIPE;
  for (int empty = 0; ReadFile(in, part, sizeof part, &got, nullptr);) {
    if (got == 0) {
      if (!pipe || ++empty > 100) break;
      Sleep(10);
      continue;
    }
    empty = 0;
    held.append(part, got);
    size_t start = 0, end;
    while ((end = held.find('\n', looked)) != std::string::npos) {
      if (end > start && !answer(held.substr(start, end - start))) return 0;
      start = looked = end + 1;
    }
    held.erase(0, start);
    looked = held.size();
  }
  if (!held.empty()) answer(held);
  return 0;
}
