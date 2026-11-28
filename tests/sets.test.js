// 실행:  node --no-warnings tests/sets.test.js   (v3 폴더에서)
// 엑셀 문제 세트 기능 검증: 직접 만든 엑셀 읽기, 못 읽는 줄 보존, 세트 골라 출제, 예전 문제 이관
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

// ── 예전(v3.0.x) DB를 미리 만들어 두기: 문제 2개 + 사진 1개 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ql-sets-"));
process.env.QUIZLIVE_DATA_DIR = tmp;
fs.mkdirSync(path.join(tmp, "uploads"));
fs.writeFileSync(path.join(tmp, "uploads", "old-photo.png"), "fake");
{
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(tmp, "quizlive.db"));
  db.exec(`CREATE TABLE quizzes (id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT NOT NULL, choice1 TEXT NOT NULL,
    choice2 TEXT NOT NULL, choice3 TEXT NOT NULL, choice4 TEXT NOT NULL, correctAnswer INTEGER NOT NULL,
    createdAt TEXT DEFAULT CURRENT_TIMESTAMP, quizType TEXT DEFAULT 'multiple', shortAnswer TEXT DEFAULT '',
    category TEXT DEFAULT '', mediaUrl TEXT DEFAULT '', mediaType TEXT DEFAULT '', timeLimit INTEGER DEFAULT 0)`);
  db.prepare("INSERT INTO quizzes (question, choice1, choice2, choice3, choice4, correctAnswer, mediaUrl, mediaType) VALUES (?,?,?,?,?,?,?,?)")
    .run("예전 객관식", "가", "나", "다", "라", 2, "/uploads/old-photo.png", "image");
  db.prepare("INSERT INTO quizzes (question, choice1, choice2, choice3, choice4, correctAnswer, quizType, shortAnswer) VALUES (?,?,?,?,?,?,?,?)")
    .run("예전 주관식", "", "", "", "", 1, "short", "정답");
  db.close();
}

const { makeClient, load } = require("./harness");
const srv = load(path.join(__dirname, "../server/server.js"));
const { writeWorkbook, readSheet } = require("../server/xlsx");

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log("  ✓", m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const host = makeClient();
  const call = (ev, data) => host.call(ev, data);

  // ── 이관 ──
  let r = await call("getSets", {});
  const legacy = r.sets.find((s) => s.name === "기존 문제");
  ok(legacy && legacy.count === 2, "예전 DB 문제 2개가 '기존 문제' 세트로 이관");
  ok(fs.existsSync(path.join(srv.setsDir, "media", "old-photo.png")), "예전 사진도 media 폴더로 복사");
  r = await call("getSet", { name: "기존 문제" });
  ok(r.quizzes[0].mediaUrl === "/uploads/old-photo.png" && r.warnings.length === 0, "이관된 문제의 사진 연결 유지");

  // ── 사람이 엑셀로 직접 만든 파일 (머리글 이름이 조금 달라도, 유형을 비워도) ──
  const handmade = [
    ["문제 유형", "주제", "질문", "보기 1", "보기 2", "보기 3", "보기 4", "답", "시간", "사진"],
    ["객관식", "안전", "소화기 사용 순서 첫 번째는?", "안전핀 뽑기", "호스 잡기", "손잡이 누르기", "쓸기", "1번", "", ""],
    ["", "", "보기 글자로 정답 적기", "사과", "배", "포도", "귤", "포도", "", ""],
    ["OX", "", "지진 때 엘리베이터를 탄다", "", "", "", "", "x", "15", ""],
    ["", "", "", "", "", "", "", "", "", ""],
    ["주관식", "", "회복 자세 이름은?", "", "", "", "", "회복자세|회복 자세", "", ""],
    ["밸런스", "", "짜장 vs 짬뽕", "짜장", "짬뽕", "", "", "", "", ""],
    ["객관식", "", "정답이 이상한 줄", "a", "b", "c", "d", "5", "", ""],
    ["OX", "", "사진 없는 줄", "", "", "", "", "O", "", "없는파일.png"],
  ];
  fs.writeFileSync(path.join(srv.setsDir, "팀원이 만든 세트.xlsx"), writeWorkbook([{ name: "Sheet1", rows: handmade }]));
  host.inbox.length = 0;
  fs.writeFileSync(path.join(srv.setsDir, "팀원이 만든 세트.xlsx"), writeWorkbook([{ name: "Sheet1", rows: handmade }]));
  await wait(500);
  ok(host.inbox.some(([ev]) => ev === "setsChanged"), "폴더에 엑셀 파일이 생기면 관리자 화면에 알림");

  r = await call("getSet", { name: "팀원이 만든 세트" });
  ok(r.quizzes.length === 6, "직접 만든 엑셀에서 문제 6개 읽음 (빈 줄 건너뜀, 이상한 줄 1개 제외)");
  const q = Object.fromEntries(r.quizzes.map((x) => [x.question, x]));
  ok(q["소화기 사용 순서 첫 번째는?"].correctAnswer === 1, "'1번' 형식 정답 인식");
  ok(q["보기 글자로 정답 적기"].quizType === "multiple" && q["보기 글자로 정답 적기"].correctAnswer === 3, "유형 비어도 객관식 추측 + 보기 글자로 정답");
  ok(q["지진 때 엘리베이터를 탄다"].correctAnswer === 2 && q["지진 때 엘리베이터를 탄다"].timeLimit === 15, "OX 소문자 x, 제한시간");
  ok(q["짜장 vs 짬뽕"].quizType === "balance", "밸런스 인식");
  ok(r.warnings.some((w) => w.row === 8), "이상한 줄은 몇 번째 줄인지 알려줌");
  ok(r.warnings.some((w) => w.row === 9 && w.message.includes("없는파일.png")), "없는 사진 파일 경고");

  // ── 앱에서 수정해도 이상한 줄은 지워지지 않음 ──
  const target = q["회복 자세 이름은?"];
  r = await call("updateQuiz", { setName: "팀원이 만든 세트", quiz: { ...target, question: "의식 없는 사람의 자세는?" } });
  ok(r.success, "앱에서 문제 수정 → 엑셀 파일에 저장");
  const rows = readSheet(fs.readFileSync(path.join(srv.setsDir, "팀원이 만든 세트.xlsx")));
  ok(rows.some((row) => row.includes("정답이 이상한 줄")), "앱이 저장해도 이상한 줄은 그대로 보존");
  ok(rows.some((row) => row.includes("의식 없는 사람의 자세는?")), "수정한 내용이 엑셀에 반영");
  ok(rows[0][0] === "유형" && rows[0][2] === "문제", "저장하면 표준 머리글로 정리");

  // ── 문제 ID 유지 (내용을 고쳐도 같은 문제로 인식 → 출제 기록 유지) ──
  ok(rows[0][10] === "ID" && rows.some((row) => row[10] === target.id), "저장하면 숨은 ID 열에 문제 ID 기록");
  r = await call("getSet", { name: "팀원이 만든 세트" });
  const edited = r.quizzes.find((x) => x.question === "의식 없는 사람의 자세는?");
  ok(edited && edited.id === target.id, "내용을 고쳐도 문제 ID는 그대로");
  r = await call("updateQuiz", { setName: "팀원이 만든 세트", quiz: { ...edited, question: "한 번 더 고침" } });
  r = await call("getSet", { name: "팀원이 만든 세트" });
  ok(r.quizzes.find((x) => x.question === "한 번 더 고침")?.id === target.id, "여러 번 고쳐도 ID 유지");
  r = await call("updateQuiz", { setName: "팀원이 만든 세트", quiz: { ...target, id: "q-not-exist" } });
  ok(!r.success, "그 사이 지워진 문제를 수정하면 새로고침 안내");

  // ── 엑셀이 파일을 잠그고 있을 때 ──
  const lockedPath = path.join(srv.setsDir, "기존 문제.xlsx");
  // 윈도우에서 엑셀이 파일을 열고 있으면 덮어쓰기가 EBUSY로 실패합니다. 그 상황을 흉내냄
  const realRename = fs.renameSync;
  fs.renameSync = () => { const e = new Error("busy"); e.code = "EBUSY"; throw e; };
  r = await call("addQuiz", { setName: "기존 문제", quiz: { quizType: "ox", question: "잠김", correctAnswer: 1 } });
  fs.renameSync = realRename;
  ok(!r.success && r.message.includes("엑셀을 닫고"), "엑셀이 파일을 열고 있으면 닫으라고 안내");
  ok(!fs.readdirSync(srv.setsDir).some((f) => f.endsWith(".tmp")), "실패해도 임시 파일이 남지 않음");
  ok(fs.existsSync(lockedPath) && readSheet(fs.readFileSync(lockedPath)).length === 3, "실패해도 원래 파일 그대로");

  // ── 세트 골라서 출제 ──
  r = await call("createRoom", { nickname: "선생님", clientKey: "host-key-sets" });
  const settings = { ...r.settings, setNames: ["기존 문제"] };
  await call("updateRoomSettings", { settings });
  const p = makeClient({ remote: true });
  await p.call("joinRoom", { roomCode: r.roomCode, nickname: "학생", clientKey: "p-key-sets" });
  r = await call("startGame", {});
  ok(r.success && p.last("showQuiz").totalQuiz === 2, "'기존 문제' 세트만 골라 출제 (2문제)");
  await call("endGameNow", {});
  await call("returnToLobby", {});

  await call("updateRoomSettings", { settings: { ...settings, setNames: ["기존 문제", "팀원이 만든 세트"] } });
  r = await call("startGame", {});
  ok(r.success && p.last("showQuiz").totalQuiz === 8, "세트 2개를 섞어서 출제 (2+6문제)");
  await call("endGameNow", {});
  await call("returnToLobby", {});

  // ── 이름 바꾸기: 게임 설정의 선택도 같이 바뀜 ──
  r = await call("renameSet", { name: "팀원이 만든 세트", newName: "안전교육" });
  ok(r.success && fs.existsSync(path.join(srv.setsDir, "안전교육.xlsx")), "세트 이름 바꾸기 = 파일 이름 바꾸기");
  ok(host.last("updateSettings").setNames.includes("안전교육"), "게임 설정에 골라둔 세트 이름도 같이 변경");

  // ── 시트 순서를 바꾼 파일: '작성법'이 첫 시트여도 '문제' 시트를 찾아 읽음 ──
  fs.writeFileSync(
    path.join(srv.setsDir, "시트순서.xlsx"),
    writeWorkbook([
      { name: "작성법", rows: [["항목", "적는 법"], ["유형", "객관식…"]] },
      { name: "문제", rows: [["유형", "문제", "정답"], ["OX", "시트 순서 바뀐 파일", "O"]] },
    ])
  );
  r = await call("getSet", { name: "시트순서" });
  ok(r.success && r.quizzes.length === 1 && r.quizzes[0].question === "시트 순서 바뀐 파일", "시트 순서를 바꿔도 '문제' 시트를 찾아 읽음");

  // ── 읽을 수 없는 형식(.xls)은 목록에 안내 ──
  fs.writeFileSync(path.join(srv.setsDir, "옛날 엑셀.xls"), "old");
  r = await call("getSets", {});
  ok(r.unsupported.some((u) => u.file === "옛날 엑셀.xls" && u.message.includes(".xlsx")), ".xls 파일은 'xlsx로 저장해 주세요' 안내");

  // ── 망가진 파일: 전체 출제면 건너뛰고, 직접 고른 경우엔 이유를 알려줌 ──
  fs.writeFileSync(path.join(srv.setsDir, "망가진 파일.xlsx"), "이건 엑셀이 아님");
  r = await call("getSets", {});
  ok(r.sets.find((x) => x.name === "망가진 파일").error, "망가진 파일은 목록에 오류로 표시");
  await call("updateRoomSettings", { settings: { ...settings, setNames: [] } });
  r = await call("startGame", {});
  ok(r.success && r.skipped.includes("망가진 파일"), "전체 출제: 망가진 파일만 빼고 게임 시작");
  await call("endGameNow", {});
  await call("returnToLobby", {});
  await call("updateRoomSettings", { settings: { ...settings, setNames: ["망가진 파일"] } });
  r = await call("startGame", {});
  ok(!r.success && r.message.includes("망가진 파일"), "직접 고른 세트가 망가졌으면 어떤 파일인지 알려줌");
  await call("updateRoomSettings", { settings: { ...settings, setNames: [] } });

  // ── 원격 참가자는 세트 접근 불가 ──
  r = await p.call("getSets", {});
  ok(!r.success, "참가자는 문제 세트 목록 조회 불가");
  r = await p.call("getSet", { name: "안전교육" });
  ok(!r.success, "참가자는 정답이 든 세트 내용 조회 불가");

  // ── 다른 세트의 똑같은 문제는 서로 다른 문제로 인식 ──
  const same = [["유형", "문제", "정답"], ["OX", "똑같은 문제", "O"]];
  fs.writeFileSync(path.join(srv.setsDir, "같은문제A.xlsx"), writeWorkbook([{ name: "문제", rows: same }]));
  fs.writeFileSync(path.join(srv.setsDir, "같은문제B.xlsx"), writeWorkbook([{ name: "문제", rows: same }]));
  const idA = (await call("getSet", { name: "같은문제A" })).quizzes[0].id;
  const idB = (await call("getSet", { name: "같은문제B" })).quizzes[0].id;
  ok(idA && idB && idA !== idB, "ID 칸 없는 엑셀이라도 세트가 다르면 같은 문제도 다른 ID");
  await call("addQuiz", { setName: "같은문제A", quiz: { quizType: "ox", question: "앱으로 추가", correctAnswer: 1 } });
  await call("addQuiz", { setName: "같은문제B", quiz: { quizType: "ox", question: "앱으로 추가", correctAnswer: 1 } });
  const addedA = (await call("getSet", { name: "같은문제A" })).quizzes.find((x) => x.question === "앱으로 추가").id;
  const addedB = (await call("getSet", { name: "같은문제B" })).quizzes.find((x) => x.question === "앱으로 추가").id;
  ok(/^q[0-9a-f]{10}$/.test(addedA) && addedA !== addedB, "앱에서 추가한 문제는 고유 ID(q+10자리)");
  ok((await call("getSet", { name: "같은문제A" })).quizzes.find((x) => x.question === "똑같은 문제").id === idA, "앱이 저장해도 원래 있던 줄의 ID는 그대로 기록");

  // ── 엑셀 양식 받기: 받은 양식을 그대로 문제 폴더에 넣으면 세트로 읽힘 ──
  r = await call("getTemplate", {});
  const templateBuf = Buffer.from(r.data, "base64");
  ok(r.success && r.fileName.endsWith(".xlsx") && readSheet(templateBuf)[0][2] === "문제", "엑셀 양식 생성 (머리글 포함)");
  fs.writeFileSync(path.join(srv.setsDir, "양식으로 만든 세트.xlsx"), templateBuf);
  r = await call("getSet", { name: "양식으로 만든 세트" });
  ok(r.quizzes.length === 4 && r.warnings.length === 0, "양식의 예시 4문제(객관식·OX·주관식·밸런스)가 오류 없이 읽힘");
  ok(new Set(r.quizzes.map((x) => x.quizType)).size === 4, "양식 예시에 4가지 유형이 모두 있음");
  r = await p.call("getTemplate", {});
  ok(!r.success, "참가자는 양식 받기 불가");

  // ── http:// 사진 주소 경고 ──
  fs.writeFileSync(
    path.join(srv.setsDir, "외부사진.xlsx"),
    writeWorkbook([{ name: "문제", rows: [["유형", "문제", "정답", "사진·영상"], ["OX", "사진 문제", "O", "http://example.com/a.png"], ["OX", "https 사진", "O", "https://example.com/b.png"]] }])
  );
  r = await call("getSet", { name: "외부사진" });
  ok(r.warnings.length === 1 && r.warnings[0].row === 2 && r.warnings[0].message.includes("http://"), "http:// 사진 주소만 경고 (https는 경고 없음)");

  console.log(`\n모두 통과: ${pass}개`);
  process.exit(0);
})().catch((e) => { console.error("실패:", e.message); process.exit(1); });
