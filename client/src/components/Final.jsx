import { useEffect, useState } from "react";
import confetti from "canvas-confetti";
import { request } from "../socket";
import { notify, toast } from "../utils/dialog";
import { downloadBase64 } from "../utils/download";
import { QUIZ_TYPE_LABEL } from "../utils/hooks";
import Sheet from "./Sheet";
import { CountUp, Dots } from "./Motion";

const rankOf = (item, index) => item.rank ?? index + 1; // 동점이면 같은 등수

// 문제별 정답률 (진행자가 버튼을 눌렀을 때만)
function StatsSheet({ stats, onClose }) {
  return (
    <Sheet title="문제별 정답률" subtitle="정답률이 낮은 문제부터 보여요. 참가자들이 헷갈린 내용을 다시 짚어주세요." onClose={onClose}>
      {stats.length === 0 ? (
        <p className="muted">정답이 있는 문제가 없어요. (밸런스게임·건너뛴 문제는 빠져요)</p>
      ) : (
        <ol className="stat-list">
          {stats.map((s) => (
            <li key={s.number} className={s.rate < 50 ? "low" : ""}>
              <div className="stat-top">
                <span className="tag num">Q{s.number}</span>
                <span className="tag">{QUIZ_TYPE_LABEL[s.quizType]}</span>
                <span className="stat-rate num">{s.rate}%</span>
              </div>
              <p className="stat-q">{s.question}</p>
              <div className="stat-bar">
                <span style={{ transform: `scaleX(${s.rate / 100})` }} />
              </div>
              <p className="muted small">
                정답 <b>{s.correctText}</b> · 맞힌 사람 {s.correct}/{s.total}명
                {s.topWrong && ` · 가장 많이 고른 오답: ${s.topWrong} (${s.topWrongCount}명)`}
              </p>
            </li>
          ))}
        </ol>
      )}
    </Sheet>
  );
}

function TeamBoard({ teamRanking, compact = false }) {
  if (!teamRanking || teamRanking.length === 0) return null;
  return (
    <section className={compact ? "team-board compact" : "team-board"}>
      <h2>팀 순위 <small className="muted">팀원 평균 점수</small></h2>
      <ol>
        {teamRanking.map((t) => (
          <li key={t.team} className={t.rank === 1 ? "top" : ""}>
            <span className="num rank">{t.rank}</span>
            <span className="name">{t.name}</span>
            <span className="muted small">{t.members.length}명</span>
            <CountUp value={t.score} className="num score" />
          </li>
        ))}
      </ol>
    </section>
  );
}

function Final({ ranking, teamRanking, myId, isHost, onLobby, onLeave }) {
  const myIndex = ranking.findIndex((user) => user.id === myId);
  const me = ranking[myIndex];
  const myTeam = me && teamRanking ? teamRanking.find((t) => t.members.some((m) => m.id === me.id)) : null;
  const podium = [ranking[1], ranking[0], ranking[2]];
  const [stats, setStats] = useState(null);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (!isHost && (myIndex < 0 || rankOf(ranking[myIndex], myIndex) > 3)) return undefined;
    const colors = ["#C6FF3D", "#3DD9FF", "#FF4D8D", "#FFB23D"];
    const end = Date.now() + 1200;
    const timer = setInterval(() => {
      if (Date.now() > end) return clearInterval(timer);
      confetti({ particleCount: 30, angle: 60, spread: 60, origin: { x: 0 }, colors });
      confetti({ particleCount: 30, angle: 120, spread: 60, origin: { x: 1 }, colors });
      return undefined;
    }, 220);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost, myIndex]);

  const showStats = async () => {
    setBusy("stats");
    const res = await request("getResultStats");
    setBusy("");
    if (!res.success) return notify(res.message, "정답률을 불러오지 못했어요");
    setStats(res.stats);
    return undefined;
  };

  const exportExcel = async () => {
    setBusy("excel");
    const res = await request("exportResult", {}, 20000);
    setBusy("");
    if (!res.success) return notify(res.message, "결과를 저장하지 못했어요");
    downloadBase64(res.fileName, res.data);
    toast("결과 엑셀을 내려받았어요");
    return undefined;
  };

  if (!isHost) {
    return (
      <main className="screen center">
        <section className="panel final-me">
          <p className="eyebrow">최종 결과</p>
          {me ? (
            <>
              <p className="my-rank num">
                {rankOf(me, myIndex)}
                <small>위</small>
              </p>
              <p className="muted">
                {ranking.length}명 중 · <CountUp value={me.score} duration={1400} className="num my-score" />점
              </p>
              {myTeam && (
                <p className="me-chip">
                  {myTeam.name} · 팀 {myTeam.rank}위 ({myTeam.score}점)
                </p>
              )}
            </>
          ) : (
            <p className="muted">순위 정보가 없어요</p>
          )}

          <ol className="mini-rank">
            {ranking.slice(0, 5).map((user, index) => (
              <li key={user.id} className={user.id === myId ? "me" : ""}>
                <span className="num">{rankOf(user, index)}</span>
                <span className="name">{user.nickname}</span>
                <span className="num">{user.score}</span>
              </li>
            ))}
          </ol>

          <p className="muted small">
            진행자가 대기실로 돌아가면 자동으로 이동해요
            <Dots />
          </p>
          <button className="btn btn-ghost" onClick={onLeave}>
            나가기
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="screen host">
      <header className="stage-top">
        <span className="logo-sm">
          SAFETY<span>QUIZ</span>
        </span>
        <span className="eyebrow">최종 순위</span>
      </header>

      <section className="podium">
        {podium.map((user, i) =>
          user ? (
            <div key={user.id} className={`step s${[2, 1, 3][i]}`}>
              <span className="name">{user.nickname}</span>
              <CountUp value={user.score} duration={1600} className="num score" />
              <div className="block">
                <span className="num">{user.rank ?? [2, 1, 3][i]}</span>
              </div>
            </div>
          ) : (
            <div key={i} className="step empty" />
          )
        )}
      </section>

      <TeamBoard teamRanking={teamRanking} />

      {ranking.length > 3 && (
        <ol className="rest" start={4}>
          {ranking.slice(3, 15).map((user, index) => (
            <li key={user.id}>
              <span className="num">{rankOf(user, index + 3)}</span>
              <span className="name">{user.nickname}</span>
              <span className="num">{user.score}</span>
            </li>
          ))}
        </ol>
      )}

      {ranking.length === 0 && <p className="muted center-text">참가자가 없어요</p>}

      <footer className="stage-bottom">
        <div className="stage-actions">
          <button className={busy === "stats" ? "btn btn-ghost is-loading" : "btn btn-ghost"} onClick={showStats} disabled={busy !== ""}>
            {busy === "stats" ? "불러오는 중…" : "문제별 정답률"}
          </button>
          <button className={busy === "excel" ? "btn btn-ghost is-loading" : "btn btn-ghost"} onClick={exportExcel} disabled={busy !== ""}>
            {busy === "excel" ? "만드는 중…" : "결과 엑셀 저장"}
          </button>
        </div>
        <div className="stage-actions">
          <button className="btn btn-ghost" onClick={onLeave}>
            방 닫기
          </button>
          <button className="btn btn-primary btn-lg" onClick={onLobby}>
            대기실로 돌아가기
          </button>
        </div>
      </footer>

      {stats && <StatsSheet stats={stats} onClose={() => setStats(null)} />}
    </main>
  );
}

export { TeamBoard };
export default Final;
