// 실행:  node --no-warnings tests/persist.test.js   (v3 폴더에서)
// 진행 중인 게임 저장·복구: 진짜 서버를 띄워 게임을 하다가 서버를 강제로 끈 뒤(정전·오류 상황)
// 다시 켜서 방·점수·진행 중인 화면이 그대로 이어지는지 확인합니다.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { writeWorkbook } = require("../server/xlsx");
const { io: connect } = require(path.join(__dirname, "../client/node_modules/socket.io-client"));

let pass = 0;
const ok = (c, m) => {
  assert.ok(c, m);
  pass += 1;
  console.log("  ✓", m);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ql-persist-"));
const dataDir = path.join(tmp, "data");
const setsDir = path.join(tmp, "sets");
fs.mkdirSync(setsDir, { recursive: true });
fs.writeFileSync(
  path.join(setsDir, "저장테스트.xlsx"),
  writeWorkbook([{ name: "문제", rows: [["유형", "문제", "정답"], ["OX", "첫 문제", "O"], ["OX", "두 번째", "X"], ["OX", "세 번째", "O"]] }])
);

const PORT = 5200 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${PORT}`;
let child = null;

async function startServer() {
  child = spawn(process.execPath, [path.join(__dirname, "../server/server.js")], {
    env: { ...process.env, PORT: String(PORT), QUIZLIVE_DATA_DIR: dataDir, QUIZLIVE_SETS_DIR: setsDir, QUIZLIVE_ADMIN_PIN: "246810", QUIZLIVE_LAUNCHER_TOKEN: "t" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 50; i += 1) {
    try {
      await fetch(`${base}/`);
      return () => log;
    } catch {
      await wait(100);
    }
  }
  throw new Error("서버가 켜지지 않았습니다:\n" + log);
}

function killServer() {
  return new Promise((resolve) => {
    child.on("exit", resolve);
    child.kill("SIGKILL"); // 정리할 틈 없이 강제 종료 (정전·오류와 같은 상황)
  });
}

const sockets = [];
function open(headers = {}) {
  return new Promise((resolve, reject) => {
    const s = connect(base, { transports: ["polling"], extraHeaders: headers, reconnection: false, forceNew: true });
    sockets.push(s);
    s.on("adminStatus", () => resolve(s));
    s.on("connect_error", reject);
  });
}
const call = (s, ev, data = {}) => new Promise((r) => s.timeout(5000).emit(ev, data, (err, res) => r(err ? { success: false } : res)));

(async () => {
  let logOf = await startServer();

  // ── 게임 진행: 방장(서버 PC) + 참가자 2명, 1번 문제 정답 공개까지 ──
  let host = await open();
  let r = await call(host, "createRoom", { nickname: "선생님", clientKey: "persist-host-1" });
  const code = r.roomCode;
  await call(host, "updateRoomSettings", { settings: { ...r.settings, setNames: ["저장테스트"], teamMode: true, teamCount: 2, autoReveal: false, autoNext: false } });

  let a = await open({ "cf-connecting-ip": "8.8.4.4" });
  let b = await open({ "cf-connecting-ip": "8.8.4.5" });
  await call(a, "joinRoom", { roomCode: code, nickname: "가영", clientKey: "persist-player-a" });
  await call(a, "chooseTeam", { team: 2 });
  await call(b, "joinRoom", { roomCode: code, nickname: "나래", clientKey: "persist-player-b" });
  r = await call(host, "startGame");
  ok(r.success, "게임 시작");
  await call(a, "submitAnswer", { selectedAnswer: 1 });
  await call(b, "submitAnswer", { selectedAnswer: 2 });
  await call(host, "revealAnswer");
  await call(host, "nextQuiz");
  await call(a, "submitAnswer", { selectedAnswer: 2 }); // 2번 문제는 답만 내고 공개 전

  await wait(2500); // 2초마다 저장
  ok(fs.existsSync(path.join(dataDir, "rooms-state.json")), "진행 중인 게임이 데이터 폴더에 저장됨");

  // ── 서버 강제 종료 → 다시 켜기 ──
  await killServer();
  sockets.forEach((s) => s.close());
  logOf = await startServer();
  await wait(300);
  ok(logOf().includes("저장해 둔 게임 1개를 다시 불러왔습니다"), "다시 켜면 저장한 게임을 불러옴");

  host = await open();
  r = await call(host, "rejoinRoom", { roomCode: code, clientKey: "persist-host-1" });
  ok(r.success && r.isHost && r.phase === "quiz" && r.currentQuiz.quizNumber === 2, "방장이 돌아오면 2번 문제 화면 그대로");

  a = await open({ "cf-connecting-ip": "8.8.4.4" });
  r = await call(a, "rejoinRoom", { roomCode: code, clientKey: "persist-player-a" });
  ok(r.success && r.myAnswer && r.myAnswer.selectedAnswer === 2, "참가자가 돌아오면 이미 낸 답도 그대로");
  ok(r.users.find((u) => u.nickname === "가영").score === 100 && r.users.find((u) => u.nickname === "가영").team === 2, "점수·조 그대로");

  b = await open({ "cf-connecting-ip": "8.8.4.5" });
  r = await call(b, "rejoinRoom", { roomCode: code, clientKey: "persist-player-b" });
  ok(r.success && r.users.find((u) => u.nickname === "나래").score === 0, "다른 참가자 점수도 그대로");

  r = await call(b, "submitAnswer", { selectedAnswer: 2 });
  ok(r.success, "이어서 답 제출 가능");
  await call(host, "revealAnswer");
  await call(host, "nextQuiz");
  await call(host, "revealAnswer");
  r = await call(host, "nextQuiz");
  ok(r.success && r.gameEnd, "끝까지 이어서 진행");
  r = await call(host, "exportResult");
  ok(r.success, "끊기기 전 문제까지 포함해 결과 엑셀 저장 가능");
  r = await call(host, "getResultStats");
  ok(r.success && r.stats.length === 3, "정답률에 3문제 모두 기록 (끊기기 전 1번 문제 포함)");

  // ── 방을 닫으면 저장 파일도 정리 ──
  await call(host, "leaveRoom");
  await wait(2500);
  ok(!fs.existsSync(path.join(dataDir, "rooms-state.json")), "방을 닫으면 저장 파일 삭제");

  // ── 망가진 저장 파일이어도 서버는 정상으로 켜짐 ──
  await killServer();
  fs.writeFileSync(path.join(dataDir, "rooms-state.json"), "{망가진 파일");
  await startServer();
  const res = await fetch(`${base}/`);
  ok(res.status === 200, "저장 파일이 망가져도 서버는 정상 시작");

  console.log(`\n모두 통과: ${pass}개`);
  sockets.forEach((s) => s.close());
  await killServer();
  process.exit(0);
})().catch(async (error) => {
  console.error(error);
  if (child) child.kill("SIGKILL");
  process.exit(1);
});
