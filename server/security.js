// ─────────────────────────────────────────────
// 보안 (접속 판별 · 관리자 인증 · PIN 무차별 대입 방지 · 업로드 검사 · 경로 검사)
//
// 관리자 규칙
// - 서버를 켠 PC에서 직접 접속(localhost)하면 자동으로 관리자
// - 다른 기기에서는 런처에 표시되는 관리자 PIN을 입력해야 관리자
// Cloudflare 터널을 거친 접속은 localhost처럼 보이지만
// cf-connecting-ip / x-forwarded-for 헤더가 붙으므로 원격으로 판단합니다.
//
// 막는 공격
// - 서버 PC에서 연 다른 웹사이트가 몰래 localhost:5000에 접속해 PIN을 읽거나 관리자가 되는 것
// - DNS 리바인딩 (가짜 도메인을 127.0.0.1로 연결해서 같은 사이트인 척하기)
// - PIN 무차별 대입 (다시 연결해서 시도 횟수 초기화)
// - 이미지인 척한 다른 파일 업로드
// - 세트 이름에 ../ 를 넣어 문제 폴더 밖 파일 건드리기
// ─────────────────────────────────────────────
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// 관리자 PIN: 런처가 정해서 넘겨줌 (런처의 [PIN 새로 만들기]로 바꿀 수 있음)
let adminPin = process.env.QUIZLIVE_ADMIN_PIN || String(crypto.randomInt(100000, 1000000));

function getAdminPin() {
  return adminPin;
}

// 런처만 아는 비밀값: PIN 조회·공개 주소 등록 같은 런처 전용 API는 이 값이 있어야 응답
const LAUNCHER_TOKEN = process.env.QUIZLIVE_LAUNCHER_TOKEN || "";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function hostnameOf(value) {
  try {
    const text = String(value || "");
    return new URL(text.includes("://") ? text : `http://${text}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// ── 접속 판별 ────────────────────────────────

// 브라우저가 보낸 Origin이 지금 접속한 주소(Host)와 같은 사이트인지
// - 같은 주소의 화면에서 보낸 요청, 개발 중 Vite(같은 PC의 다른 포트)는 허용
// - 다른 웹사이트(evil.com 등)에서 몰래 보낸 요청은 거부
// Origin이 없으면 브라우저가 아닌 프로그램(런처, 테스트)이므로 허용
function isSameSiteOrigin(headers = {}) {
  const origin = headers.origin;
  if (!origin) return true;
  if (origin === "null") return false;
  const originHost = hostnameOf(origin);
  const host = hostnameOf(headers.host);
  if (!originHost) return false;
  // localhost와 127.0.0.1은 같은 PC이므로 같은 사이트로 봄
  if (LOOPBACK_HOSTS.has(originHost) && LOOPBACK_HOSTS.has(host)) return true;
  if (originHost === host) return true;
  // Cloudflare 임시 터널을 거친 요청: 터널이 Host를 localhost로 바꿔 보내는 경우에도 참가자가 막히지 않게
  // (터널을 거친 요청은 isLocalRequest에서 항상 원격으로 판단되므로 관리자 권한과는 무관)
  if (headers["cf-connecting-ip"] && originHost.endsWith(".trycloudflare.com")) return true;
  return false;
}

// 서버 PC에서 직접 연 화면인지 (= 자동 관리자)
function isLocalRequest(address, headers = {}) {
  if (!LOOPBACK.has(String(address || ""))) return false;

  if (headers["cf-connecting-ip"] || headers["cf-ray"] || headers["x-forwarded-for"] || headers["x-real-ip"]) {
    return false;
  }

  // DNS 리바인딩 대비: 주소창이 localhost일 때만 서버 PC로 인정
  if (headers.host && !LOOPBACK_HOSTS.has(hostnameOf(headers.host))) return false;

  // 다른 웹사이트에서 보낸 요청은 서버 PC에서 왔더라도 관리자로 보지 않음
  if (headers.origin && !LOOPBACK_HOSTS.has(hostnameOf(headers.origin))) return false;

  return true;
}

// 런처 전용 API: 서버 PC + 브라우저가 아닌 요청 + (런처로 켰다면) 런처 비밀값 일치
function isLauncherRequest(req) {
  if (!isLocalRequest(req.socket.remoteAddress, req.headers)) return false;
  if (req.headers.origin) return false;
  if (LAUNCHER_TOKEN) return safeEqual(req.headers["x-launcher-token"] || "", LAUNCHER_TOKEN);
  return true;
}

// 런처 전용 API를 런처가 아닌 곳에서 불렀을 때의 응답
// 서버 PC의 프로그램(브라우저 아님)에는 "SAFETY QUIZ 서버"라는 것만 알려줌
// → 런처가 예전에 비정상 종료돼 남은 자기 서버를 알아보고 정리할 수 있게 (PIN 등은 주지 않음)
function rejectLauncherRequest(req, res) {
  if (isLocalRequest(req.socket.remoteAddress, req.headers) && !req.headers.origin) {
    res.status(403).json({ success: false, app: "SAFETY QUIZ" });
    return;
  }
  res.status(404).end();
}

// 접속한 사람의 IP (Cloudflare를 거쳤으면 Cloudflare가 알려준 실제 IP)
function clientIp(address, headers = {}) {
  const ip = String(address || "");
  if (LOOPBACK.has(ip) && headers["cf-connecting-ip"]) return String(headers["cf-connecting-ip"]);
  return ip;
}

// ── 관리자 토큰 (원격 기기가 PIN을 맞히면 발급, 12시간 뒤 만료) ──
const ADMIN_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const adminTokens = new Map(); // token -> 만료 시각

function issueAdminToken() {
  const now = Date.now();
  for (const [token, expires] of adminTokens) if (now > expires) adminTokens.delete(token);
  const token = crypto.randomBytes(24).toString("hex");
  adminTokens.set(token, now + ADMIN_TOKEN_TTL_MS);
  return token;
}

function isValidAdminToken(token) {
  if (!token) return false;
  const expires = adminTokens.get(String(token));
  if (!expires) return false;
  if (Date.now() > expires) {
    adminTokens.delete(String(token));
    return false;
  }
  return true;
}

function isAdminHttp(req) {
  if (isLocalRequest(req.socket.remoteAddress, req.headers)) return true;
  return isValidAdminToken(req.headers["x-admin-token"]);
}

// ── PIN 무차별 대입 방지 ─────────────────────
// 소켓마다가 아니라 IP마다 셈 (다시 연결해도 초기화되지 않음)
// 서버 전체 실패가 너무 많으면 잠시 PIN 로그인을 모두 막음 (IP를 바꿔가며 시도하는 경우 대비)
// 같은 와이파이의 다른 사람이 PIN을 몇 번 틀려도 진행자 태블릿이 바로 막히지 않게 IP당 10번
// (10번/10분이면 6자리 PIN 90만 개를 찍는 데 1년이 넘게 걸림. 서버 PC 화면은 PIN이 필요 없어 영향 없음)
const PIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_PIN_FAILS_PER_IP = 10;
const MAX_PIN_FAILS_TOTAL = 50;
const pinFails = new Map(); // ip -> [실패 시각...]
let pinFailsTotal = [];

const recentFails = (list, now) => list.filter((t) => now - t < PIN_WINDOW_MS);

function pinLockMessage(ip) {
  const now = Date.now();
  // 한 번 틀리고 다시 안 온 IP 기록이 계속 쌓이지 않게 정리
  if (pinFails.size > 1000) {
    for (const [key, list] of pinFails) if (!recentFails(list, now).length) pinFails.delete(key);
  }
  pinFailsTotal = recentFails(pinFailsTotal, now);
  if (pinFailsTotal.length >= MAX_PIN_FAILS_TOTAL) {
    return "PIN 시도가 너무 많아 잠시 막았어요. 10분 뒤 다시 시도하세요.";
  }
  const mine = recentFails(pinFails.get(ip) || [], now);
  if (mine.length) pinFails.set(ip, mine);
  else pinFails.delete(ip);
  if (mine.length >= MAX_PIN_FAILS_PER_IP) {
    return "PIN을 여러 번 틀려서 10분 동안 시도할 수 없어요.";
  }
  return null;
}

// PIN 확인: { success, token } 또는 { success: false, message }
function tryAdminPin(ip, pin) {
  const locked = pinLockMessage(ip);
  if (locked) return { success: false, message: locked };

  if (!safeEqual(String(pin ?? "").trim(), adminPin)) {
    const now = Date.now();
    const mine = recentFails(pinFails.get(ip) || [], now);
    mine.push(now);
    pinFails.set(ip, mine);
    pinFailsTotal.push(now);
    console.warn(`[보안] 관리자 PIN 실패 (${ip}, ${mine.length}회)`);
    return { success: false, message: `PIN이 맞지 않습니다. (${mine.length}/${MAX_PIN_FAILS_PER_IP})` };
  }

  pinFails.delete(ip);
  return { success: true, token: issueAdminToken() };
}

// PIN 바꾸기: 예전 PIN으로 받은 관리자 확인증은 모두 무효, 틀린 횟수 기록도 초기화
function changeAdminPin(next) {
  const value = String(next ?? "");
  if (!/^\d{6}$/.test(value)) throw new Error("PIN은 숫자 6자리여야 합니다.");
  adminPin = value;
  adminTokens.clear();
  pinFails.clear();
  pinFailsTotal = [];
}

// ── 참여코드 무작위 대입 방지 ───────────────
// 수련회처럼 같은 와이파이에 있는 휴대폰들은 Cloudflare에서 보면 IP가 하나로 보임 (통신사도 여러 폰이 IP를 나눠 씀)
// → IP 하나만 막으면 오타 몇 번에 모두가 막힐 수 있어서 두 단계로 셈
//   1) 연결(휴대폰 화면) 하나에서 10번 틀리면 그 연결만 막음 → 다른 사람은 영향 없음
//   2) 같은 IP 전체에서 10분에 300번 틀리면 그 IP를 잠시 막음 → 연결을 바꿔가며 찍는 것 대비
//      (300번/10분이면 6자리 코드 90만 개를 다 찍는 데 한 달 가까이 걸림)
const JOIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_JOIN_FAILS_PER_SOCKET = 10;
const MAX_JOIN_FAILS_PER_IP = 300;
const joinFails = new Map(); // ip -> [실패 시각...]

function joinLockMessage(ip, socketFails = 0) {
  if (socketFails >= MAX_JOIN_FAILS_PER_SOCKET) {
    return "참여코드를 너무 많이 틀렸어요. 진행자 화면의 6자리 코드를 확인하고 새로고침한 뒤 다시 입력하세요.";
  }
  const now = Date.now();
  if (joinFails.size > 1000) {
    for (const [key, list] of joinFails) if (!list.some((t) => now - t < JOIN_WINDOW_MS)) joinFails.delete(key);
  }
  const mine = (joinFails.get(ip) || []).filter((t) => now - t < JOIN_WINDOW_MS);
  if (mine.length) joinFails.set(ip, mine);
  else joinFails.delete(ip);
  return mine.length >= MAX_JOIN_FAILS_PER_IP ? "참여코드 입력 시도가 너무 많아 잠시 막았어요. 10분 뒤 다시 시도하세요." : null;
}

function recordJoinFail(ip) {
  const now = Date.now();
  const mine = (joinFails.get(ip) || []).filter((t) => now - t < JOIN_WINDOW_MS);
  mine.push(now);
  joinFails.set(ip, mine);
  if (mine.length === MAX_JOIN_FAILS_PER_IP) console.warn(`[보안] 참여코드 대량 실패로 IP 입장 제한 (${ip})`);
}

// ── Express / Socket.IO에 보안 설정 적용 ─────
function applyHttpSecurity(app, cors) {
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff"); // 브라우저가 파일 종류를 멋대로 추측하지 않게
    res.setHeader("X-Frame-Options", "SAMEORIGIN"); // 다른 사이트가 화면을 몰래 끼워 넣지 못하게
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  // 다른 웹사이트에서 보낸 요청은 거부 (같은 주소의 화면·개발 중 Vite만 허용)
  app.use((req, res, next) => {
    if (!isSameSiteOrigin(req.headers)) {
      res.status(403).json({ success: false, message: "허용되지 않은 접속입니다." });
      return;
    }
    next();
  });

  app.use(cors((req, cb) => cb(null, { origin: isSameSiteOrigin(req.headers) && Boolean(req.headers.origin) })));
}

// 웹소켓은 브라우저의 CORS 보호를 받지 않으므로, 연결할 때 직접 출처를 확인
function socketAllowRequest(req, cb) {
  cb(null, isSameSiteOrigin(req.headers));
}

// ── 업로드 파일 검사 ─────────────────────────
// 브라우저가 알려준 형식만 믿지 않고 파일 첫 몇 바이트(매직 넘버)로 실제 형식 확인
function looksLikeMedia(filePath, mimetype) {
  let head;
  try {
    const fd = fs.openSync(filePath, "r");
    head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
  } catch {
    return false;
  }
  const ascii = (start, end) => head.toString("latin1", start, end);
  switch (mimetype) {
    case "image/jpeg":
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case "image/png":
      return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/gif":
      return ascii(0, 4) === "GIF8";
    case "image/webp":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
    case "video/mp4":
      return ascii(4, 8) === "ftyp";
    case "video/quicktime":
      return ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(ascii(4, 8));
    case "video/webm":
      return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    default:
      return false;
  }
}

// ── 경로 검사 ────────────────────────────────
// fileName이 dir 바로 안의 파일을 가리킬 때만 전체 경로를 돌려줌 (../ , 절대경로, 하위폴더 차단)
function resolveInsideDir(dir, fileName) {
  const value = String(fileName ?? "");
  // \ / 는 폴더 이동, : 는 윈도우 드라이브(C:)·숨은 데이터 스트림, 나머지는 윈도우 파일 이름에 못 쓰는 문자
  if (!value || /[\\/:*?"<>|\u0000-\u001F]/.test(value)) throw new Error("이름이 올바르지 않아요.");
  const base = path.resolve(dir);
  const file = path.resolve(base, value);
  if (path.dirname(file) !== base) throw new Error("이름이 올바르지 않아요.");
  return file;
}

module.exports = {
  getAdminPin,
  changeAdminPin,
  joinLockMessage,
  recordJoinFail,
  safeEqual,
  isSameSiteOrigin,
  isLocalRequest,
  isLauncherRequest,
  rejectLauncherRequest,
  clientIp,
  isAdminHttp,
  isValidAdminToken,
  tryAdminPin,
  applyHttpSecurity,
  socketAllowRequest,
  looksLikeMedia,
  resolveInsideDir,
};
