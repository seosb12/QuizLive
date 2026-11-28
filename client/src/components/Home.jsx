import { useEffect, useRef, useState } from "react";
import { CodeInput, useShake } from "./Motion";

function Home({ onCreate, onJoin }) {
  const params = new URLSearchParams(window.location.search);
  const codeFromLink = (params.get("code") || "").replace(/\D/g, "").slice(0, 6);

  const [mode, setMode] = useState("join");
  const [code, setCode] = useState(codeFromLink);
  const [nickname, setNickname] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 틀린 칸을 흔들기 위한 신호 (숫자가 바뀔 때마다 한 번 흔들림)
  const [codeShake, setCodeShake] = useState(0);
  const [nameShake, setNameShake] = useState(0);
  const nameShaking = useShake(nameShake);
  const nicknameRef = useRef(null);
  const codeRef = useRef(null);

  useEffect(() => {
    if (codeFromLink) nicknameRef.current?.focus();
  }, [codeFromLink]);

  const submit = async (event) => {
    event.preventDefault();
    const name = nickname.trim();

    if (mode === "join" && code.length !== 6) {
      setError("참여코드 6자리를 입력하세요.");
      setCodeShake((n) => n + 1);
      codeRef.current?.focus();
      return;
    }
    if (!name) {
      setError("닉네임을 입력하세요.");
      setNameShake((n) => n + 1);
      nicknameRef.current?.focus();
      return;
    }

    setError("");
    setBusy(true);
    try {
      if (mode === "join") {
        const ok = await onJoin(code, name);
        // 없는 방 등으로 입장하지 못하면 참여코드 칸을 흔들어 알려줌
        if (ok === false) setCodeShake((n) => n + 1);
      } else {
        await onCreate(name);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="screen center">
      <form className="panel home" onSubmit={submit} noValidate>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <h1 className="brand-name">
            SAFETY<span>QUIZ</span>
          </h1>
          <p className="muted">실시간 참여형 퀴즈</p>
        </div>

        <div className="segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "join"}
            className={mode === "join" ? "on" : ""}
            onClick={() => setMode("join")}
          >
            참가하기
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "create"}
            className={mode === "create" ? "on" : ""}
            onClick={() => setMode("create")}
          >
            방 만들기
          </button>
        </div>

        {mode === "join" && (
          <div className="field">
            <span>참여코드</span>
            <CodeInput value={code} onChange={setCode} shake={codeShake} inputRef={codeRef} />
          </div>
        )}

        <label className="field">
          <span>닉네임</span>
          <input
            ref={nicknameRef}
            className={nameShaking ? "input shake" : "input"}
            placeholder={mode === "join" ? "화면에 보일 이름" : "진행자 이름"}
            maxLength={16}
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
          />
        </label>

        {error && <p className="form-error">{error}</p>}

        <button className={busy ? "btn btn-primary btn-lg is-loading" : "btn btn-primary btn-lg"} type="submit" disabled={busy}>
          {busy ? "연결 중…" : mode === "join" ? "입장하기" : "방 만들기"}
        </button>

        <p className="hint">
          {mode === "join"
            ? "진행자 화면에 보이는 6자리 코드를 입력하세요."
            : "서버 PC가 아니면 런처에 표시된 관리자 PIN이 필요해요."}
        </p>
      </form>
    </main>
  );
}

export default Home;
