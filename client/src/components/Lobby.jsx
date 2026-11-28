import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { request } from "../socket";
import { notify } from "../utils/dialog";
import { QUIZ_TYPE_LABEL } from "../utils/hooks";
import Sheet from "./Sheet";
import { Dots } from "./Motion";

const teamName = (team) => `${team}조`;

// 게임 시작 전 문제 미리보기 (랜덤 순서여도 여기서 본 순서대로 시작)
function PreviewSheet({ preview, onReshuffle, onStart, onClose, busy }) {
  return (
    <Sheet
      title={`이번 게임 문제 ${preview.quizzes.length}개`}
      subtitle={preview.random ? "랜덤 순서예요. 이 순서 그대로 시작돼요." : "저장된 순서대로 나와요."}
      onClose={onClose}
      actions={
        <>
          {preview.random && (
            <button type="button" className="btn btn-ghost" onClick={onReshuffle} disabled={busy}>
              다시 섞기
            </button>
          )}
          <button type="button" className={busy ? "btn btn-primary is-loading" : "btn btn-primary"} onClick={onStart} disabled={busy}>
            이 순서로 게임 시작
          </button>
        </>
      }
    >
      {preview.skipped?.length > 0 && <p className="form-error">읽을 수 없는 세트는 빠져요: {preview.skipped.join(", ")}</p>}
      <ol className="preview-list">
        {preview.quizzes.map((q) => (
          <li key={`${q.number}-${q.id}`}>
            <span className="num idx">{q.number}</span>
            <div>
              <div className="tags">
                <span className="tag">{QUIZ_TYPE_LABEL[q.quizType]}</span>
                {q.category && <span className="tag tag-accent">{q.category}</span>}
                <span className="tag num">{q.timeLimit}s</span>
                {q.hasMedia && <span className="tag">사진·영상</span>}
                {q.setName && <span className="tag tag-dim">{q.setName}</span>}
              </div>
              <p className="q">{q.question}</p>
              <p className="a">{q.answer}</p>
            </div>
          </li>
        ))}
      </ol>
    </Sheet>
  );
}

// copy to clipboard: 누르면 "복사됨 ✓"으로 바뀌어 복사가 끝났음을 알림
function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 클립보드 권한이 없는 환경(일부 http 접속)에서는 예전 방식으로 복사
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <button type="button" className={copied ? "btn btn-ghost btn-sm copy-btn copied" : "btn btn-ghost btn-sm copy-btn"} onClick={copy}>
      {copied ? "복사됨 ✓" : "참여 주소 복사"}
    </button>
  );
}

// 참가자가 조 고르기 (팀전일 때 대기실에서)
function TeamPicker({ count, myTeam }) {
  const [busy, setBusy] = useState(false);
  const pick = async (team) => {
    setBusy(true);
    const res = await request("chooseTeam", { team });
    setBusy(false);
    if (!res.success) notify(res.message, "조를 고르지 못했어요");
  };
  return (
    <div className="team-pick">
      <p className="muted small">{myTeam ? "다른 조로 바꾸려면 다시 누르세요" : "내 조를 골라주세요 (안 고르면 자동 배정)"}</p>
      <div className="team-pick-grid">
        {Array.from({ length: count }, (_, i) => i + 1).map((team) => (
          <button key={team} type="button" className={myTeam === team ? "btn btn-primary" : "btn btn-ghost"} onClick={() => pick(team)} disabled={busy}>
            {teamName(team)}
          </button>
        ))}
      </div>
    </div>
  );
}

function JoinQr({ url }) {
  const [src, setSrc] = useState("");

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { margin: 1, width: 360, color: { dark: "#0E0F1A", light: "#FFFFFF" } })
      .then((data) => alive && setSrc(data))
      .catch(() => alive && setSrc(""));
    return () => {
      alive = false;
    };
  }, [url]);

  return src ? <img className="qr" src={src} alt="참가 QR 코드" /> : null;
}

function Lobby({ roomCode, myId, users, isHost, settings, publicUrl, onCreateQuiz, onSettings, onStart, onKick, onLeave }) {
  const players = users.filter((user) => user.role === "player");
  const me = users.find((user) => user.id === myId);
  const [starting, setStarting] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const teamMode = Boolean(settings?.teamMode);
  const teamCount = Number(settings?.teamCount) || 0;

  // 방장이 서버 PC(localhost)에서 접속했다면 Cloudflare 주소를, 아니면 지금 주소를 안내
  const isLocalHost = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const baseUrl = publicUrl || (isLocalHost ? "" : window.location.origin);
  const joinUrl = baseUrl ? `${baseUrl}/?code=${roomCode}` : "";

  const start = async () => {
    setStarting(true);
    await onStart();
    setStarting(false);
  };

  const openPreview = async (reshuffle = false) => {
    setPreviewBusy(true);
    const res = await request("previewGame", { reshuffle });
    setPreviewBusy(false);
    if (!res.success) return notify(res.message, "미리보기를 할 수 없어요");
    setPreview(res);
    return undefined;
  };

  const startFromPreview = async () => {
    setPreview(null);
    await start();
  };

  if (!isHost) {
    return (
      <main className="screen center">
        <section className="panel waiting">
          <p className="eyebrow">ROOM {roomCode}</p>
          <div className="pulse" aria-hidden="true" />
          <h1 className="title">입장 완료</h1>
          <p className="me-chip">
            {me?.nickname}
            {teamMode && me?.team ? ` · ${teamName(me.team)}` : ""}
          </p>
          {teamMode && <TeamPicker count={teamCount} myTeam={me?.team ?? null} />}
          <p className="muted">
            진행자가 게임을 시작하면 자동으로 넘어가요
            <Dots />
          </p>
          <p className="count">
            <b className="num">{players.length}</b>명 참가 중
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
      <header className="host-bar">
        <span className="logo-sm">
          SAFETY<span>QUIZ</span>
        </span>
        <div className="host-bar-actions">
          <button className="btn btn-ghost btn-sm" onClick={onSettings}>
            게임 설정
          </button>
          <button className="btn btn-ghost btn-sm" onClick={onCreateQuiz}>
            문제 관리
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => openPreview(false)} disabled={previewBusy}>
            문제 미리보기
          </button>
          <button className="btn btn-ghost btn-sm" onClick={onLeave}>
            방 닫기
          </button>
        </div>
      </header>

      <section className="lobby-grid">
        <div className="join-card">
          <p className="eyebrow">참여코드</p>
          <p className="room-code num">{roomCode}</p>

          {joinUrl ? (
            <>
              <JoinQr url={joinUrl} />
              <p className="join-url">{baseUrl.replace(/^https?:\/\//, "")}</p>
              <CopyButton text={joinUrl} />
            </>
          ) : (
            <p className="muted small">
              런처에서 서버를 시작하면 참가용 QR 코드가 여기에 표시돼요.
            </p>
          )}
        </div>

        <div className="players-card">
          <div className="players-head">
            <h2>참가자</h2>
            <span className="num big-count">
              {players.length}
              <small>/{settings?.maxPlayers ?? "-"}</small>
            </span>
          </div>

          {players.length === 0 ? (
            <div className="empty">
              <div className="pulse" aria-hidden="true" />
              <p>참가자를 기다리는 중</p>
            </div>
          ) : teamMode ? (
            <div className="team-columns">
              {[...Array.from({ length: teamCount }, (_, i) => i + 1), null].map((team) => {
                const members = players.filter((u) => (team === null ? !u.team : u.team === team));
                if (team === null && members.length === 0) return null;
                return (
                  <div key={team ?? "none"} className="team-col">
                    <h3>
                      {team === null ? "아직 안 고름" : teamName(team)} <span className="num muted">{members.length}</span>
                    </h3>
                    <ul className="chips">
                      {members.map((user) => (
                        <li key={user.id} className={user.connected === false ? "chip off" : "chip"}>
                          <span>{user.nickname}</span>
                          <button type="button" className="kick" onClick={() => onKick(user)} aria-label={`${user.nickname} 내보내기`} title="내보내기">
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          ) : (
            <ul className="chips">
              {players.map((user) => (
                <li key={user.id} className={user.connected === false ? "chip off" : "chip"}>
                  <span>{user.nickname}</span>
                  <button
                    type="button"
                    className="kick"
                    onClick={() => onKick(user)}
                    aria-label={`${user.nickname} 내보내기`}
                    title="내보내기"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}

          {settings && (
            <dl className="summary">
              <div>
                <dt>문제 세트</dt>
                <dd title={(settings.setNames || []).join(", ")}>
                  {settings.setNames?.length ? `${settings.setNames.length}개` : "전체"}
                </dd>
              </div>
              <div>
                <dt>제한시간</dt>
                <dd className="num">{settings.questionTime}s</dd>
              </div>
              <div>
                <dt>문제 수</dt>
                <dd>{settings.questionLimit > 0 ? `${settings.questionLimit}개` : "전체"}</dd>
              </div>
              <div>
                <dt>순서</dt>
                <dd>{settings.randomQuestionOrder ? "랜덤" : "저장순"}</dd>
              </div>
              <div>
                <dt>정답 공개</dt>
                <dd>{settings.autoReveal ? `자동 (+${settings.autoRevealDelay}s)` : "직접"}</dd>
              </div>
              <div>
                <dt>팀전</dt>
                <dd>{teamMode ? `${teamCount}개 조` : "끔"}</dd>
              </div>
              <div>
                <dt>속도 보너스</dt>
                <dd>{settings.speedBonusEnabled ? `+${settings.speedBonusMax}` : "끔"}</dd>
              </div>
            </dl>
          )}

          <button className={starting ? "btn btn-primary btn-xl is-loading" : "btn btn-primary btn-xl"} onClick={start} disabled={starting}>
            {starting ? "시작하는 중…" : "게임 시작"}
          </button>
        </div>
      </section>

      {preview && (
        <PreviewSheet
          preview={preview}
          busy={previewBusy || starting}
          onReshuffle={() => openPreview(true)}
          onStart={startFromPreview}
          onClose={() => setPreview(null)}
        />
      )}
    </main>
  );
}

export default Lobby;
