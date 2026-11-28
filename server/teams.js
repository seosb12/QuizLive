// ─────────────────────────────────────────────
// 팀전 모드
// - 참가자는 대기실에서 조를 고름 (안 고르면 게임 시작 때 인원이 적은 조에 자동 배정)
// - 팀 점수 = 팀원 점수의 평균 (조마다 인원이 달라도 공정하게)
// ─────────────────────────────────────────────
const teamName = (team) => `${team}조`;

function teamCountOf(room) {
  return room.settings.teamMode ? Number(room.settings.teamCount) || 2 : 0;
}

function isValidTeam(room, team) {
  const n = Number(team);
  return Number.isInteger(n) && n >= 1 && n <= teamCountOf(room);
}

// 인원이 가장 적은 조 (같으면 번호가 작은 조)
function smallestTeam(room, players) {
  const count = teamCountOf(room);
  let best = 1;
  let bestSize = Infinity;
  for (let team = 1; team <= count; team += 1) {
    const size = players.filter((p) => p.team === team).length;
    if (size < bestSize) {
      best = team;
      bestSize = size;
    }
  }
  return best;
}

// 조가 없거나 조 수를 줄여서 없는 조에 있는 참가자를 자동 배정
function assignMissingTeams(room, players) {
  if (!room.settings.teamMode) return;
  players.forEach((p) => {
    if (!isValidTeam(room, p.team)) p.team = null;
  });
  players.forEach((p) => {
    if (p.team === null || p.team === undefined) p.team = smallestTeam(room, players);
  });
}

// 팀 순위 (팀원이 없는 조는 제외). 점수가 같으면 같은 등수
function getTeamRanking(room, players) {
  if (!room.settings.teamMode) return null;
  const teams = [];
  for (let team = 1; team <= teamCountOf(room); team += 1) {
    const members = players.filter((p) => p.team === team);
    if (members.length === 0) continue;
    const total = members.reduce((sum, m) => sum + m.score, 0);
    teams.push({
      team,
      name: teamName(team),
      score: Math.round(total / members.length),
      total,
      members: members.map((m) => ({ id: m.id, nickname: m.nickname, score: m.score })),
    });
  }
  teams.sort((a, b) => b.score - a.score || a.team - b.team);
  let rank = 0;
  return teams.map((t, i) => {
    if (i === 0 || t.score !== teams[i - 1].score) rank += 1;
    return { ...t, rank };
  });
}

module.exports = { teamName, teamCountOf, isValidTeam, smallestTeam, assignMissingTeams, getTeamRanking };
