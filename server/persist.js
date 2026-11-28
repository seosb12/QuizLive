// ─────────────────────────────────────────────
// 진행 중인 게임 저장 · 복구
//
// 서버가 갑자기 꺼져도(오류, 노트북 절전, 런처 재시작 등) 다시 켜면
// 방·참가자·점수·진행 중인 문제를 그대로 이어서 할 수 있도록
// 2초마다 바뀐 내용이 있으면 데이터 폴더의 rooms-state.json에 저장합니다.
//
// 참가자는 각자 브라우저의 비밀 키로 자기 자리에 자동으로 돌아옵니다.
// ─────────────────────────────────────────────
const fs = require("fs");
const path = require("path");

const SAVE_INTERVAL_MS = 2000;
const MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12시간이 지난 저장본은 버림

// 저장할 항목 (타이머·소켓 연결 같은 실행 중에만 의미 있는 값은 제외)
const ROOM_FIELDS = [
  "code", "currentQuizIndex", "currentQuiz", "currentTimeLimit", "currentQuizStartedAt", "currentQuizEndAt",
  "answers", "penalties", "penaltyApplied", "gameStarted", "phase", "settings", "autoNextAt", "autoRevealAt",
  "quizList", "usedQuizIds", "finalRanking", "finalTeamRanking", "history",
];
const USER_FIELDS = ["id", "key", "nickname", "role", "score", "submitted", "team"];

function serializeRooms(rooms) {
  return Object.values(rooms).map((room) => {
    const data = {};
    ROOM_FIELDS.forEach((key) => {
      if (room[key] !== undefined) data[key] = room[key];
    });
    data.bannedKeys = [...(room.bannedKeys || [])];
    data.users = room.users.map((user) => {
      const u = {};
      USER_FIELDS.forEach((key) => {
        if (user[key] !== undefined) u[key] = user[key];
      });
      return u;
    });
    return data;
  });
}

// 불러온 방: 모두 "연결 끊김" 상태로 시작 (돌아오면 자리 복귀)
function deserializeRoom(data, now = Date.now()) {
  return {
    autoNextTimer: null,
    autoRevealTimer: null,
    preparedQuizList: null,
    preparedKey: null,
    history: [],
    ...data,
    bannedKeys: new Set(data.bannedKeys || []),
    users: (data.users || []).map((user) => ({
      ...user,
      connected: false,
      socketId: null,
      disconnectedAt: now,
      removeTimer: null,
    })),
  };
}

function createRoomPersistence({ dir, rooms, onRestore }) {
  const file = path.join(dir, "rooms-state.json");
  let lastSaved = null;
  let timer = null;

  function save() {
    const list = serializeRooms(rooms);
    const body = JSON.stringify(list);
    if (body === lastSaved) return;
    try {
      if (list.length === 0) {
        fs.rmSync(file, { force: true });
      } else {
        // 임시 파일에 쓴 뒤 바꿔치기 → 저장 도중 꺼져도 파일이 깨지지 않음
        const temp = `${file}.tmp`;
        fs.writeFileSync(temp, JSON.stringify({ savedAt: Date.now(), rooms: list }));
        fs.renameSync(temp, file);
      }
      lastSaved = body;
    } catch (error) {
      console.error("게임 상태 저장 실패:", error.message);
    }
  }

  function restore() {
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return 0; // 저장된 게임 없음
    }
    if (!saved || !Array.isArray(saved.rooms) || Date.now() - Number(saved.savedAt || 0) > MAX_AGE_MS) {
      fs.rmSync(file, { force: true });
      return 0;
    }

    let count = 0;
    saved.rooms.forEach((data) => {
      if (!data || !/^\d{6}$/.test(String(data.code)) || rooms[data.code] || !Array.isArray(data.users)) return;
      const room = deserializeRoom(data);
      rooms[room.code] = room;
      count += 1;
      if (onRestore) onRestore(room);
    });
    lastSaved = JSON.stringify(serializeRooms(rooms));
    return count;
  }

  function start() {
    timer = setInterval(save, SAVE_INTERVAL_MS);
    timer.unref(); // 이 타이머 때문에 서버가 안 꺼지는 일이 없도록
  }

  return { file, save, restore, start, stop: () => clearInterval(timer) };
}

module.exports = { createRoomPersistence, serializeRooms, deserializeRoom };
