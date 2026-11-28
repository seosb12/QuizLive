import { useCallback, useEffect, useRef, useState } from "react";
import socket, { getAdminToken, getClientKey, getSavedRoom, request, saveRoom, setAdminToken } from "./socket";
import { confirmDialog, notify, toast } from "./utils/dialog";

import Home from "./components/Home";
import Lobby from "./components/Lobby";
import CreateQuiz from "./components/CreateQuiz";
import GameSettings from "./components/GameSettings";
import Quiz from "./components/Quiz";
import Result from "./components/Result";
import Final from "./components/Final";

function App() {
  const [page, setPage] = useState("home");
  const [roomCode, setRoomCode] = useState("");
  const [myId, setMyId] = useState("");
  const [isHost, setIsHost] = useState(false);
  const [users, setUsers] = useState([]);
  const [settings, setSettings] = useState(null);
  const [defaultSettings, setDefaultSettings] = useState({});

  const [currentQuiz, setCurrentQuiz] = useState(null);
  const [myAnswer, setMyAnswer] = useState(null);
  const [result, setResult] = useState(null);
  const [ranking, setRanking] = useState([]);
  const [teamRanking, setTeamRanking] = useState(null);

  const [connected, setConnected] = useState(socket.connected);
  const [hostOnline, setHostOnline] = useState(true);
  const [publicUrl, setPublicUrl] = useState("");

  const roomRef = useRef("");

  const resetToHome = useCallback(() => {
    saveRoom(null);
    roomRef.current = "";
    setPage("home");
    setRoomCode("");
    setMyId("");
    setIsHost(false);
    setUsers([]);
    setCurrentQuiz(null);
    setMyAnswer(null);
    setResult(null);
    setRanking([]);
    setHostOnline(true);
  }, []);

  // 서버가 보내준 방 상태로 화면을 맞춥니다 (입장·재접속 공통)
  const applySnapshot = useCallback((snap) => {
    roomRef.current = snap.roomCode;
    saveRoom(snap.roomCode);
    setRoomCode(snap.roomCode);
    setMyId(snap.userId);
    setIsHost(snap.isHost);
    setUsers(snap.users || []);
    setSettings(snap.settings);
    if (snap.defaultSettings) setDefaultSettings(snap.defaultSettings);
    setHostOnline(true);

    if (snap.phase === "quiz" && snap.currentQuiz) {
      setCurrentQuiz(snap.currentQuiz);
      setMyAnswer(snap.myAnswer ? snap.myAnswer.selectedAnswer : null);
      setResult(null);
      setPage("quiz");
    } else if (snap.phase === "result" && snap.result) {
      setResult(snap.result);
      setPage("result");
    } else if (snap.phase === "final" && snap.ranking) {
      setRanking(snap.ranking);
      setTeamRanking(snap.teamRanking || null);
      setPage("final");
    } else {
      setPage((prev) => (prev === "createQuiz" || prev === "settings" ? prev : "lobby"));
    }
  }, []);

  useEffect(() => {
    // 휴대폰 등에서 PIN으로 관리자가 됐던 탭이면, 다시 연결될 때 확인증으로 관리자 권한을 되찾음
    const restoreAdmin = async () => {
      const token = getAdminToken();
      if (!token) return;
      const res = await request("adminLogin", { token });
      if (res.tokenExpired) setAdminToken(null);
    };

    const tryRejoin = async () => {
      const saved = getSavedRoom();
      if (!saved?.roomCode) return;

      const res = await request("rejoinRoom", { roomCode: saved.roomCode, clientKey: getClientKey() });
      if (res.success) {
        applySnapshot(res);
      } else if (roomRef.current) {
        resetToHome();
        notify("방이 종료되었거나 다시 들어갈 수 없습니다.", "연결 종료");
      } else {
        saveRoom(null);
      }
    };

    const handlers = {
      connect: async () => {
        setConnected(true);
        await restoreAdmin();
        tryRejoin();
      },
      disconnect: () => setConnected(false),
      updateUsers: setUsers,
      updateSettings: setSettings,
      publicUrl: (url) => setPublicUrl(url || ""),
      hostStatus: ({ connected: online }) => setHostOnline(online),
      showQuiz: (quiz) => {
        setCurrentQuiz(quiz);
        setMyAnswer(null);
        setResult(null);
        setPage("quiz");
      },
      showResult: (data) => {
        setResult(data);
        setPage("result");
      },
      gameEnd: (data) => {
        setRanking(data.ranking || []);
        setTeamRanking(data.teamRanking || null);
        setPage("final");
      },
      backToLobby: () => {
        setCurrentQuiz(null);
        setResult(null);
        setRanking([]);
        setPage("lobby");
      },
      roomClosed: (data) => {
        resetToHome();
        notify(data?.message || "방이 종료되었습니다.", "방 종료");
      },
      kicked: (data) => {
        resetToHome();
        notify(data?.message || "방장에 의해 퇴장되었습니다.", "퇴장");
      },
      sessionMoved: (data) => {
        resetToHome();
        notify(data?.message || "다른 곳에서 같은 자리로 접속했습니다.", "연결 이동");
      },
    };

    Object.entries(handlers).forEach(([event, fn]) => socket.on(event, fn));
    // 화면이 준비되기 전에 이미 연결됐으면 connect 알림을 놓치므로 지금 상태로 맞춤
    // (안 맞추면 연결돼 있는데도 "연결이 끊겼어요" 안내가 계속 보임)
    setConnected(socket.connected);
    if (socket.connected) restoreAdmin().then(tryRejoin);

    return () => {
      Object.entries(handlers).forEach(([event, fn]) => socket.off(event, fn));
    };
  }, [applySnapshot, resetToHome]);

  // ── 동작 ────────────────────────────────────
  // 실패하면 안내 (관리자 PIN 입력 창을 직접 취소한 경우는 안내 생략)
  const fail = (res) => {
    if (!res.success && !res.canceled) notify(res.message || "요청을 처리하지 못했습니다.", "앗");
    return !res.success;
  };

  // 다른 기기에서 방을 만들면 request가 관리자 PIN을 물어본 뒤 다시 시도함 (socket.js)
  const createRoom = async (nickname) => {
    const res = await request("createRoom", { nickname, clientKey: getClientKey() });
    if (fail(res)) return;
    applySnapshot(res);
  };

  const joinRoom = async (code, nickname) => {
    const res = await request("joinRoom", { roomCode: code, nickname, clientKey: getClientKey() });
    if (fail(res)) return false; // 입장 실패 → 처음 화면이 참여코드 칸을 흔들어 알려줌
    applySnapshot(res);
    return true;
  };

  const saveSettings = async (next) => {
    const res = await request("updateRoomSettings", { settings: next });
    if (fail(res)) return false;
    setSettings(res.settings);
    toast("설정을 저장했어요");
    return true;
  };

  const startGame = async () => {
    const res = await request("startGame");
    if (fail(res)) return;
    if (res.skipped?.length) toast(`읽을 수 없는 세트는 빼고 시작했어요: ${res.skipped.join(", ")}`);
  };
  const revealAnswer = async () => fail(await request("revealAnswer"));

  // 잘못 낸 문제·시간이 부족할 때: 점수 없이 다음 문제로
  const skipQuiz = async () => {
    const ok = await confirmDialog(
      "이 문제를 건너뛸까요? 아무도 점수를 받지 않고 다음 문제로 넘어가요. 건너뛴 문제는 출제 기록에 남지 않아요.",
      "문제 건너뛰기",
      "건너뛰기",
      "취소"
    );
    if (ok) fail(await request("skipQuiz"));
  };
  const nextQuiz = async () => fail(await request("nextQuiz"));

  const submitAnswer = async (answer) => {
    const res = await request("submitAnswer", { selectedAnswer: answer });
    if (res.success) setMyAnswer(answer);
    else notify(res.message, "제출 실패");
    return res.success;
  };

  const endGameNow = async () => {
    const ok = await confirmDialog("지금까지의 점수로 게임을 끝낼까요?", "게임 종료", "종료", "계속 진행", true);
    if (ok) fail(await request("endGameNow"));
  };

  const goLobbyAfterGame = async () => {
    if (isHost) {
      if (fail(await request("returnToLobby"))) return;
    }
    setCurrentQuiz(null);
    setResult(null);
    setRanking([]);
    setPage("lobby");
  };

  const kickPlayer = async (user) => {
    const ok = await confirmDialog(
      `"${user.nickname}" 님을 내보낼까요? 같은 기기로는 다시 들어올 수 없어요.`,
      "참가자 내보내기",
      "내보내기",
      "취소",
      true
    );
    if (!ok) return;
    if (!fail(await request("kickPlayer", { userId: user.id }))) toast(`${user.nickname} 님을 내보냈어요`);
  };

  const leaveGame = async () => {
    const message = isHost
      ? "방장이 나가면 방이 종료되고 모든 참가자가 나가게 됩니다."
      : "방에서 나갈까요?";
    if (!(await confirmDialog(message, "나가기", "나가기", "취소", isHost))) return;
    await request("leaveRoom");
    resetToHome();
  };

  // ── 화면 ────────────────────────────────────
  let content = null;

  if (page === "home") {
    content = <Home onCreate={createRoom} onJoin={joinRoom} />;
  } else if (page === "lobby") {
    content = (
      <Lobby
        roomCode={roomCode}
        myId={myId}
        users={users}
        isHost={isHost}
        settings={settings}
        publicUrl={publicUrl}
        onCreateQuiz={() => setPage("createQuiz")}
        onSettings={() => setPage("settings")}
        onStart={startGame}
        onKick={kickPlayer}
        onLeave={leaveGame}
      />
    );
  } else if (page === "settings" && settings) {
    content = <GameSettings settings={settings} defaults={defaultSettings} onSave={saveSettings} onBack={() => setPage("lobby")} />;
  } else if (page === "createQuiz") {
    content = <CreateQuiz onBack={() => setPage("lobby")} />;
  } else if (page === "quiz" && currentQuiz) {
    content = (
      <Quiz
        quiz={currentQuiz}
        users={users}
        isHost={isHost}
        myAnswer={myAnswer}
        onSubmit={submitAnswer}
        onReveal={revealAnswer}
        onSkip={skipQuiz}
        onEndGame={endGameNow}
      />
    );
  } else if (page === "result" && result) {
    content = (
      <Result result={result} myId={myId} isHost={isHost} onNext={nextQuiz} onEndGame={endGameNow} onKick={kickPlayer} />
    );
  } else if (page === "final") {
    content = (
      <Final ranking={ranking} teamRanking={teamRanking} myId={myId} isHost={isHost} onLobby={goLobbyAfterGame} onLeave={leaveGame} />
    );
  }

  return (
    <>
      {!connected && <div className="banner banner-warn">연결이 끊겼어요. 다시 연결하는 중…</div>}
      {connected && !isHost && !hostOnline && page !== "home" && (
        <div className="banner">방장 연결이 잠시 끊겼어요. 그대로 기다려 주세요.</div>
      )}
      {content}
    </>
  );
}

export default App;
