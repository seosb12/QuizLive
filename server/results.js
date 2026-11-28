// ─────────────────────────────────────────────
// 게임 결과 기록 · 문제별 정답률 · 결과 엑셀
//
// 정답을 공개할 때마다 그 문제의 답안을 room.history에 쌓아 두고,
// 게임이 끝난 뒤 진행자가 버튼을 누를 때만 정답률을 보여주거나 엑셀로 만들어 줍니다.
// ─────────────────────────────────────────────
const { writeWorkbook } = require("./xlsx");

const TYPE_LABEL = { multiple: "객관식", ox: "OX", short: "주관식", balance: "밸런스" };

// 답안을 사람이 읽는 글자로 (예: 2 → "2번 · 심폐소생술", 1 → "O")
function answerText(quiz, answer) {
  if (answer === null || answer === undefined || answer === "") return "";
  const type = quiz.quizType || "multiple";
  if (type === "short") return String(answer);
  if (type === "ox") return Number(answer) === 1 ? "O" : "X";
  if (type === "balance") return Number(answer) === 1 ? `A · ${quiz.choice1}` : `B · ${quiz.choice2}`;
  return `${answer}번 · ${quiz[`choice${answer}`] ?? ""}`;
}

function correctText(quiz) {
  const type = quiz.quizType || "multiple";
  if (type === "balance") return "(정답 없음)";
  if (type === "short") return String(quiz.shortAnswer || "").split(/[|\n]/).map((s) => s.trim()).filter(Boolean).join(" / ");
  return answerText(quiz, quiz.correctAnswer);
}

// 정답 공개(또는 건너뛰기) 때 한 문제의 결과를 기록
function recordQuizResult(room, quiz, players, { skipped = false } = {}) {
  room.history = room.history || [];
  room.history.push({
    number: room.currentQuizIndex + 1,
    quizId: quiz.id,
    setName: quiz.setName || "",
    question: quiz.question,
    quizType: quiz.quizType || "multiple",
    category: quiz.category || "",
    correctText: correctText(quiz),
    skipped,
    answers: players.map((user) => {
      const answer = skipped ? null : room.answers[user.id];
      return {
        userId: user.id,
        nickname: user.nickname,
        team: user.team ?? null,
        submitted: Boolean(answer),
        answerText: answer ? answerText(quiz, answer.selectedAnswer) : "",
        isCorrect: answer ? answer.isCorrect === true : false,
        earned: answer ? answer.earnedScore : 0,
        penalty: skipped ? 0 : room.penalties[user.id] || 0,
      };
    }),
  });
}

// 문제별 정답률 (낮은 순). 밸런스게임·건너뛴 문제는 정답이 없어서 제외
function buildStats(room) {
  return (room.history || [])
    .filter((h) => !h.skipped && h.quizType !== "balance")
    .map((h) => {
      const total = h.answers.length;
      const submitted = h.answers.filter((a) => a.submitted).length;
      const correct = h.answers.filter((a) => a.isCorrect).length;

      // 가장 많이 고른 오답 (헷갈린 부분을 짚어주기 위해)
      const wrongCount = {};
      h.answers.forEach((a) => {
        if (a.submitted && !a.isCorrect) wrongCount[a.answerText] = (wrongCount[a.answerText] || 0) + 1;
      });
      const [topWrong, topWrongCount] = Object.entries(wrongCount).sort((x, y) => y[1] - x[1])[0] || ["", 0];

      return {
        number: h.number,
        question: h.question,
        quizType: h.quizType,
        category: h.category,
        correctText: h.correctText,
        total,
        submitted,
        correct,
        rate: total ? Math.round((correct / total) * 100) : 0,
        topWrong,
        topWrongCount,
      };
    })
    .sort((a, b) => a.rate - b.rate || a.number - b.number);
}

const pad = (n) => String(n).padStart(2, "0");

function resultFileName(date = new Date()) {
  return `퀴즈결과_${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}.xlsx`;
}

// 결과 엑셀: 순위 · (팀 순위) · 문제별 정답률 · 답안 전체
function buildResultWorkbook(room, ranking, teamRanking = null) {
  const history = room.history || [];
  const sheets = [];

  sheets.push({
    name: "순위",
    header: true,
    widths: [8, 20, ...(teamRanking ? [10] : []), 10, 10, 10],
    rows: [
      ["순위", "닉네임", ...(teamRanking ? ["팀"] : []), "점수", "맞힌 문제", "제출한 문제"],
      ...ranking.map((user) => {
        const mine = history.map((h) => h.answers.find((a) => a.userId === user.id)).filter(Boolean);
        return [
          user.rank,
          user.nickname,
          ...(teamRanking ? [user.teamName || ""] : []),
          user.score,
          mine.filter((a) => a.isCorrect).length,
          mine.filter((a) => a.submitted).length,
        ];
      }),
    ],
  });

  if (teamRanking) {
    sheets.push({
      name: "팀 순위",
      header: true,
      widths: [8, 12, 10, 10, 40],
      rows: [
        ["순위", "팀", "팀 점수(평균)", "인원", "팀원"],
        ...teamRanking.map((t) => [t.rank, t.name, t.score, t.members.length, t.members.map((m) => m.nickname).join(", ")]),
      ],
    });
  }

  const stats = buildStats(room);
  sheets.push({
    name: "문제별 정답률",
    header: true,
    widths: [8, 50, 10, 24, 10, 10, 10, 24],
    rows: [
      ["번호", "문제", "유형", "정답", "정답률(%)", "맞힌 사람", "제출", "가장 많이 고른 오답"],
      ...stats.map((s) => [
        s.number,
        s.question,
        TYPE_LABEL[s.quizType] || "",
        s.correctText,
        s.rate,
        s.correct,
        s.submitted,
        s.topWrong ? `${s.topWrong} (${s.topWrongCount}명)` : "",
      ]),
    ],
  });

  // 답안 전체: 줄 = 참가자, 열 = 문제 (O/X 표시와 답)
  const players = ranking.map((u) => ({ id: u.id, nickname: u.nickname }));
  sheets.push({
    name: "답안",
    header: true,
    widths: [20, ...history.map(() => 22)],
    rows: [
      ["닉네임", ...history.map((h) => `${h.number}. ${h.question}`.slice(0, 60))],
      ["(정답)", ...history.map((h) => (h.skipped ? "(건너뜀)" : h.correctText))],
      ...players.map((p) => [
        p.nickname,
        ...history.map((h) => {
          if (h.skipped) return "";
          const a = h.answers.find((x) => x.userId === p.id);
          if (!a || !a.submitted) return "미제출";
          if (h.quizType === "balance") return a.answerText;
          return `${a.isCorrect ? "O" : "X"} ${a.answerText}`;
        }),
      ]),
    ],
  });

  return writeWorkbook(sheets);
}

module.exports = { answerText, correctText, recordQuizResult, buildStats, buildResultWorkbook, resultFileName };
