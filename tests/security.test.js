// 실행:  node --no-warnings tests/security.test.js   (v3 폴더에서)
// 보안 검증: 가짜 환경(harness)이 아니라 진짜 서버를 임시 폴더로 띄워서 실제 HTTP·소켓 요청으로 공격을 시도합니다.
// - 다른 웹사이트에서 PIN 훔치기 / 관리자 되기
// - 세트 이름으로 문제 폴더 밖 파일 건드리기
// - PIN 무차별 대입
// - 정답 공개 전 정답 여부 알아내기
// - 가짜 이미지 업로드, 압축 폭탄 엑셀
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ql-sec-"));
process.env.QUIZLIVE_DATA_DIR = path.join(tmp, "data");
process.env.QUIZLIVE_SETS_DIR = path.join(tmp, "sets");
process.env.QUIZLIVE_ADMIN_PIN = "654321";
process.env.QUIZLIVE_LAUNCHER_TOKEN = "launcher-secret-for-test";
fs.mkdirSync(process.env.QUIZLIVE_SETS_DIR, { recursive: true });

const srv = require("../server/server.js");
const { writeWorkbook, writeZip, readWorkbook } = require("../server/xlsx");
const { io: connect } = require(path.join(__dirname, "../client/node_modules/socket.io-client"));

let pass = 0;
const ok = (c, m) => {
  assert.ok(c, m);
  pass += 1;
  console.log("  ✓", m);
};

let base = "";
const sockets = [];

function open(extraHeaders = {}) {
  return new Promise((resolve) => {
    const s = connect(base, { transports: ["polling"], extraHeaders, reconnection: false, forceNew: true });
    sockets.push(s);
    let status = null;
    s.on("adminStatus", (st) => {
      status = st;
      resolve({ s, admin: st.isAdmin, error: null });
    });
    s.on("connect_error", (error) => resolve({ s, admin: false, error }));
    setTimeout(() => resolve({ s, admin: status?.isAdmin ?? false, error: status ? null : "timeout" }), 3000);
  });
}

const call = (s, ev, data) => new Promise((r) => s.timeout(3000).emit(ev, data, (err, res) => r(err ? { success: false, timeout: true } : res)));

(async () => {
  await new Promise((r) => srv.server.listen(0, "127.0.0.1", r));
  const port = srv.server.address().port;
  base = `http://127.0.0.1:${port}`;

  // ── 1. 다른 웹사이트에서 접근 ─────────────────
  let res = await fetch(`${base}/api/launcher-status`, { headers: { origin: "https://evil.example" } });
  let text = await res.text();
  ok(res.status === 403 && !text.includes("654321"), "다른 웹사이트는 PIN 조회 불가");
  ok(!res.headers.get("access-control-allow-origin"), "다른 웹사이트에 CORS 허용 헤더를 주지 않음");

  res = await fetch(`${base}/api/launcher-status`);
  text = await res.text();
  ok(res.status === 403 && !text.includes("654321") && JSON.parse(text).app === "SAFETY QUIZ", "런처 비밀값 없으면 PIN 없이 '우리 서버'라는 것만 알려줌");

  res = await fetch(`${base}/api/launcher-status`, { headers: { "x-launcher-token": "launcher-secret-for-test" } });
  ok(res.status === 200 && (await res.json()).adminPin === "654321", "런처 비밀값이 맞으면 PIN 조회 가능");

  res = await fetch(`${base}/api/public-url`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ url: "https://phishing.example" }),
  });
  ok(res.status === 403, "다른 웹사이트는 QR 주소 바꾸기 불가");

  res = await fetch(`${base}/api/public-url`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://phishing.example" }),
  });
  ok(res.status === 404, "런처 비밀값 없으면 QR 주소 바꾸기 불가");

  res = await fetch(`${base}/`, { headers: { origin: `http://localhost:5173` } });
  ok(res.status !== 403, "개발 중 Vite(같은 PC 다른 포트)는 허용");
  ok(res.headers.get("x-content-type-options") === "nosniff", "보안 헤더(nosniff) 적용");

  let c = await open({ origin: "https://evil.example" });
  ok(c.error && !c.admin, "다른 웹사이트는 소켓 연결 자체가 거부됨");

  // DNS 리바인딩: 브라우저 주소창은 evil.example인데 실제로는 127.0.0.1로 연결된 경우
  // (fetch·소켓 클라이언트는 Host를 바꿀 수 없어서 http.request로 직접 보냄)
  const raw = (method, urlPath, headers) =>
    new Promise((resolve) => {
      const req = require("http").request({ host: "127.0.0.1", port, path: urlPath, method, headers }, (resp) => {
        let body = "";
        resp.on("data", (d) => (body += d));
        resp.on("end", () => resolve({ status: resp.statusCode, body }));
      });
      req.end();
    });
  let rr = await raw("POST", "/api/upload", { host: `evil.example:${port}`, origin: `http://evil.example:${port}` });
  ok(rr.status === 403 && rr.body.includes("관리자"), "DNS 리바인딩(가짜 도메인→127.0.0.1)은 관리자로 인정 안 함");
  rr = await raw("GET", "/api/launcher-status", { host: `evil.example:${port}`, "x-launcher-token": "launcher-secret-for-test" });
  ok(rr.status === 404 && !rr.body.includes("654321"), "DNS 리바인딩으로는 런처 API 접근 불가");
  rr = await raw("GET", "/", { host: "abc.trycloudflare.com", origin: "https://abc.trycloudflare.com", "cf-connecting-ip": "9.9.9.9" });
  ok(rr.status === 200, "Cloudflare 주소로 접속한 참가자 화면은 정상");
  rr = await raw("POST", "/api/upload", { host: `localhost:${port}`, origin: "https://abc.trycloudflare.com", "cf-connecting-ip": "9.9.9.9" });
  ok(rr.status === 403 && rr.body.includes("관리자"), "터널이 Host를 localhost로 바꿔도 참가자는 통과, 관리자는 아님");
  rr = await raw("GET", "/", { host: `localhost:${port}`, origin: "https://evil.trycloudflare.com" });
  ok(rr.status === 403, "터널을 거치지 않은 trycloudflare 출처는 거부");

  c = await open({ "cf-connecting-ip": "9.9.9.9" });
  ok(!c.error && !c.admin, "Cloudflare로 들어온 참가자는 연결되지만 관리자가 아님");

  const local = await open({ origin: `http://localhost:${port}`, host: `localhost:${port}` });
  ok(!local.error && local.admin, "서버 PC 브라우저(localhost)는 자동 관리자 유지");
  const admin = local.s;

  // ── 2. 세트 이름으로 폴더 밖 파일 건드리기 ─────────
  const outside = path.join(tmp, "outside.xlsx");
  fs.writeFileSync(outside, writeWorkbook([{ name: "문제", rows: [["유형", "문제", "정답"], ["주관식", "비밀", "secret"]] }]));

  for (const name of ["../outside", "..\\outside", `${tmp}/outside`, "sub/../../outside", "C:outside", "outside:hidden"]) {
    const r = await call(admin, "getSet", { name });
    ok(r.success === false && !JSON.stringify(r).includes("secret"), `getSet "${name}" 거부`);
  }
  let r = await call(admin, "deleteSet", { name: "../outside" });
  ok(r.success === false && fs.existsSync(outside), "deleteSet으로 폴더 밖 파일 옮기기 불가");
  r = await call(admin, "renameSet", { name: "../outside", newName: "가져옴" });
  ok(r.success === false && fs.existsSync(outside), "renameSet으로 폴더 밖 파일 가져오기 불가");
  r = await call(admin, "addQuiz", { setName: "../outside", quiz: { quizType: "ox", question: "x", correctAnswer: 1 } });
  ok(r.success === false, "addQuiz로 폴더 밖 파일 덮어쓰기 불가");

  // ── 3. PIN 무차별 대입 ───────────────────
  for (let i = 1; i <= 5; i += 1) {
    const att = await open({ "cf-connecting-ip": "5.5.5.5" }); // 매번 새 연결 = 예전엔 횟수가 초기화되던 방식
    await call(att.s, "adminLogin", { pin: String(100000 + i) });
    att.s.close();
  }
  let att = await open({ "cf-connecting-ip": "5.5.5.5" });
  r = await call(att.s, "adminLogin", { pin: "654321" });
  ok(r.success === false, "같은 IP로 5번 틀리면 다시 연결해도 맞는 PIN까지 막힘");
  att = await open({ "cf-connecting-ip": "6.6.6.6" });
  r = await call(att.s, "adminLogin", { pin: "654321" });
  ok(r.success === true && r.adminToken, "다른 IP의 정상 사용자는 로그인 가능");

  // ── 4. 정답 공개 전 정답 여부 알아내기 ──────────
  r = await call(admin, "createSet", { name: "보안테스트" });
  ok(r.success, "테스트 세트 생성");
  await call(admin, "addQuiz", { setName: "보안테스트", quiz: { quizType: "ox", question: "불나면 119?", correctAnswer: 1 } });
  r = await call(admin, "createRoom", { nickname: "방장", clientKey: "sec-host-key-01" });
  const code = r.roomCode;
  const roomSettings = r.settings;
  await call(admin, "updateRoomSettings", { settings: { ...roomSettings, setNames: ["../outside"] } });
  r = await call(admin, "startGame");
  ok(r.success === false, "출제 세트에 폴더 밖 경로를 넣어도 그 파일로 게임 시작 불가");
  await call(admin, "updateRoomSettings", { settings: { ...roomSettings, setNames: ["보안테스트"] } });

  const p = await open({ "cf-connecting-ip": "7.7.7.7" });
  await call(p.s, "joinRoom", { roomCode: code, nickname: "참가자", clientKey: "sec-player-key-1" });
  r = await call(admin, "startGame");
  ok(r.success, "게임 시작");
  r = await call(p.s, "submitAnswer", { selectedAnswer: 1 });
  ok(r.success && r.isCorrect === undefined, "제출 응답에 정답 여부 없음");
  const p2 = await open({ "cf-connecting-ip": "7.7.7.7" }); // 새로고침
  r = await call(p2.s, "rejoinRoom", { roomCode: code, clientKey: "sec-player-key-1" });
  ok(r.success && r.myAnswer && r.myAnswer.selectedAnswer === 1, "새로고침해도 내가 고른 답은 유지");
  ok(r.myAnswer.isCorrect === undefined && r.myAnswer.earnedScore === undefined, "새로고침해도 정답 공개 전엔 맞았는지 알 수 없음");

  // ── 5. 가짜 이미지 업로드 ──────────────────
  const form = new FormData();
  form.append("file", new Blob(["<html><script>alert(1)</script></html>"], { type: "image/png" }), "evil.png");
  res = await fetch(`${base}/api/upload`, { method: "POST", body: form });
  ok(res.status === 400, "이미지인 척한 HTML 파일 업로드 거부");
  ok(!fs.readdirSync(path.join(process.env.QUIZLIVE_SETS_DIR, "media")).some((f) => f.endsWith(".png")), "거부된 파일은 남지 않음");

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const form2 = new FormData();
  form2.append("file", new Blob([png], { type: "image/png" }), "ok.png");
  res = await fetch(`${base}/api/upload`, { method: "POST", body: form2 });
  ok(res.status === 200 && (await res.json()).success, "진짜 PNG 업로드는 허용");

  const form3 = new FormData();
  form3.append("file", new Blob([png], { type: "image/png" }), "ok.png");
  res = await fetch(`${base}/api/upload`, { method: "POST", body: form3, headers: { "cf-connecting-ip": "8.8.8.8" } });
  ok(res.status === 403, "원격(PIN 없음)은 업로드 불가");

  // ── 6. 압축 폭탄 엑셀 ─────────────────────
  const bomb = writeZip({ "xl/worksheets/sheet1.xml": Buffer.alloc(60 * 1024 * 1024) });
  ok(bomb.length < 1024 * 1024, `압축 폭탄 준비 (${Math.round(bomb.length / 1024)}KB → 60MB)`);
  assert.throws(() => readWorkbook(bomb), /너무 큽니다/);
  ok(true, "압축 폭탄은 풀기 전에 중단");
  fs.writeFileSync(path.join(process.env.QUIZLIVE_SETS_DIR, "폭탄.xlsx"), bomb);
  r = await call(admin, "getSets");
  ok(r.success && r.sets.find((s) => s.name === "폭탄")?.error, "폭탄 파일이 있어도 서버는 살아 있고 목록에 오류로 표시");

  console.log(`\n모두 통과: ${pass}개`);
  sockets.forEach((s) => s.close());
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
