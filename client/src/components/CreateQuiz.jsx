import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import socket, { API_BASE, getAdminToken, mediaSrc, request } from "../socket";
import { confirmDialog, notify, promptText, toast } from "../utils/dialog";
import { downloadBase64 } from "../utils/download";
import { QUIZ_TYPE_LABEL } from "../utils/hooks";

const EMPTY = {
  id: null,
  quizType: "multiple",
  category: "",
  question: "",
  mediaUrl: "",
  mediaType: "",
  timeLimit: 0,
  choice1: "",
  choice2: "",
  choice3: "",
  choice4: "",
  correctAnswer: 1,
  shortAnswer: "",
};

const TYPES = ["multiple", "ox", "short", "balance"];

function answerSummary(quiz) {
  if (quiz.quizType === "short") return quiz.shortAnswer.split(/[|\n]/).join(" / ");
  if (quiz.quizType === "ox") return Number(quiz.correctAnswer) === 1 ? "O" : "X";
  if (quiz.quizType === "balance") return `A ${quiz.choice1} · B ${quiz.choice2}`;
  return `${quiz.correctAnswer}번 · ${quiz[`choice${quiz.correctAnswer}`] ?? ""}`;
}

const LAST_SET_KEY = "ql.lastSet";

function rememberSet(name) {
  try {
    sessionStorage.setItem(LAST_SET_KEY, name || "");
  } catch {
    // 저장 못 해도 동작에는 문제 없음
  }
}

function CreateQuiz({ onBack }) {
  // 문제 세트 = 문제 폴더의 엑셀 파일 하나
  const [sets, setSets] = useState([]);
  const [folder, setFolder] = useState("");
  const [setName, setSetName] = useState(() => {
    try {
      return sessionStorage.getItem(LAST_SET_KEY) || "";
    } catch {
      return "";
    }
  });
  const [warnings, setWarnings] = useState([]);
  const [unsupported, setUnsupported] = useState([]);
  const [loadError, setLoadError] = useState("");

  const [quizzes, setQuizzes] = useState([]);
  const [usedIds, setUsedIds] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [keyword, setKeyword] = useState("");

  const setNameRef = useRef(setName);
  setNameRef.current = setName;

  // 세트 목록 불러오기 → 고른 세트가 없어졌으면 첫 번째 세트로
  const loadSets = useCallback(async () => {
    const res = await request("getSets");
    if (!res.success) {
      notify(res.message, "문제 세트를 불러오지 못했어요");
      return [];
    }
    setSets(res.sets);
    setUnsupported(res.unsupported || []);
    setFolder(res.folder || "");
    const names = res.sets.map((item) => item.name);
    if (!names.includes(setNameRef.current)) {
      const next = names[0] || "";
      setSetName(next);
      rememberSet(next);
    }
    return res.sets;
  }, []);

  const loadSet = useCallback(async (name) => {
    if (!name) {
      setQuizzes([]);
      setWarnings([]);
      setLoadError("");
      return;
    }
    const res = await request("getSet", { name });
    if (name !== setNameRef.current) return; // 그 사이 다른 세트를 골랐으면 무시
    if (!res.success) {
      setQuizzes([]);
      setWarnings([]);
      setLoadError(res.message);
      return;
    }
    setLoadError("");
    setQuizzes(res.quizzes);
    setWarnings(res.warnings || []);
    setUsedIds(res.usedQuizIds || []);
  }, []);

  useEffect(() => {
    loadSets();
  }, [loadSets]);

  useEffect(() => {
    loadSet(setName);
  }, [setName, loadSet]);

  // 다른 PC·엑셀에서 파일이 바뀌면 자동 새로고침
  useEffect(() => {
    const onChanged = async () => {
      await loadSets();
      loadSet(setNameRef.current);
    };
    const onUsage = (list) => setUsedIds(list || []);
    socket.on("setsChanged", onChanged);
    socket.on("updateQuizUsage", onUsage);
    return () => {
      socket.off("setsChanged", onChanged);
      socket.off("updateQuizUsage", onUsage);
    };
  }, [loadSets, loadSet]);

  const pickSet = (name) => {
    setSetName(name);
    rememberSet(name);
    setForm(EMPTY);
    setError("");
  };

  const createSet = async () => {
    const name = await promptText("새 문제 세트", "세트 이름 (예: 수련회 1일차, 넌센스)", "", "만들기");
    if (!name) return;
    const res = await request("createSet", { name });
    if (!res.success) return notify(res.message, "만들지 못했어요");
    await loadSets();
    pickSet(res.name);
    toast(`"${res.name}" 세트를 만들었어요`);
    return undefined;
  };

  const renameSet = async () => {
    if (!setName) return;
    const name = await promptText("세트 이름 바꾸기", "새 이름", setName, "바꾸기");
    if (!name || name === setName) return;
    const res = await request("renameSet", { name: setName, newName: name });
    if (!res.success) return notify(res.message, "이름을 바꾸지 못했어요");
    setNameRef.current = res.name;
    pickSet(res.name);
    await loadSets();
    return undefined;
  };

  // 팀원에게 나눠줄 빈 엑셀 양식 (예시 4줄 + 작성법)
  const downloadTemplate = async () => {
    const res = await request("getTemplate");
    if (!res.success) return notify(res.message, "양식을 만들지 못했어요");
    downloadBase64(res.fileName, res.data);
    toast("엑셀 양식을 내려받았어요. 작성해서 문제 폴더에 넣으면 세트로 나타나요");
    return undefined;
  };

  const deleteSet = async () => {
    if (!setName) return;
    const ok = await confirmDialog(
      `"${setName}" 세트(문제 ${quizzes.length}개)를 삭제할까요? 파일은 문제 폴더의 '삭제된 세트' 폴더로 옮겨져서 나중에 되살릴 수 있어요.`,
      "세트 삭제",
      "삭제",
      "취소",
      true
    );
    if (!ok) return;
    const res = await request("deleteSet", { name: setName });
    if (!res.success) return notify(res.message, "삭제하지 못했어요");
    await loadSets();
    return undefined;
  };

  const set = (key) => (e) => {
    const value = e && e.target ? e.target.value : e;
    setForm((prev) => ({ ...prev, [key]: value }));
    if (error) setError("");
  };

  const categories = useMemo(
    () => [...new Set(quizzes.map((q) => q.category).filter(Boolean))],
    [quizzes]
  );

  const usedSet = useMemo(() => new Set(usedIds.map(String)), [usedIds]);

  const visible = useMemo(() => {
    const word = keyword.trim().toLowerCase();
    return quizzes.filter((quiz) => {
      const used = usedSet.has(String(quiz.id));
      if (filter === "used" && !used) return false;
      if (filter === "unused" && used) return false;
      if (!word) return true;
      return [quiz.category, quiz.question, quiz.choice1, quiz.choice2, quiz.choice3, quiz.choice4, quiz.shortAnswer, QUIZ_TYPE_LABEL[quiz.quizType]]
        .join(" ")
        .toLowerCase()
        .includes(word);
    });
  }, [quizzes, usedSet, filter, keyword]);

  const usedCount = quizzes.filter((q) => usedSet.has(String(q.id))).length;

  const upload = async (file) => {
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) {
      notify("100MB 이하 파일만 올릴 수 있어요.", "파일이 너무 커요");
      return;
    }

    const body = new FormData();
    body.append("file", file);
    setUploading(true);

    try {
      const token = getAdminToken();
      const res = await fetch(`${API_BASE}/api/upload`, {
        method: "POST",
        body,
        headers: token ? { "x-admin-token": token } : {},
      });
      const data = await res.json().catch(() => ({ success: false, message: "서버 응답을 읽지 못했어요." }));
      if (!data.success) {
        notify(data.message || "업로드에 실패했어요.", "업로드 실패");
        return;
      }
      setForm((prev) => ({ ...prev, mediaUrl: data.mediaUrl, mediaType: data.mediaType }));
    } catch {
      notify("업로드 중 연결이 끊겼어요.", "업로드 실패");
    } finally {
      setUploading(false);
    }
  };

  const validate = () => {
    if (!form.question.trim()) return "문제를 입력하세요.";
    if (form.quizType === "multiple" && [1, 2, 3, 4].some((n) => !String(form[`choice${n}`]).trim())) {
      return "보기 4개를 모두 입력하세요.";
    }
    if (form.quizType === "balance" && (!form.choice1.trim() || !form.choice2.trim())) {
      return "선택지 A와 B를 모두 입력하세요.";
    }
    if (form.quizType === "short" && !form.shortAnswer.trim()) return "정답을 입력하세요.";
    const t = Number(form.timeLimit) || 0;
    if (t !== 0 && (t < 5 || t > 300)) return "문제별 제한시간은 5~300초 (0이면 기본값)";
    return "";
  };

  const save = async () => {
    const message = validate();
    if (message) {
      setError(message);
      return;
    }

    setSaving(true);
    const payload = { ...form, timeLimit: Number(form.timeLimit) || 0 };
    const res = await request(form.id ? "updateQuiz" : "addQuiz", { setName, quiz: payload });
    setSaving(false);

    if (!res.success) {
      setError(res.message);
      return;
    }

    // 다시 시도해서 저장에 성공하면 이전 실패 안내(예: 엑셀에서 열려 있음)를 지움
    setError("");
    await loadSet(setName);
    loadSets();
    toast(form.id ? "문제를 수정했어요" : "문제를 저장했어요");
    setForm((prev) => ({ ...EMPTY, quizType: prev.quizType, category: prev.category }));
  };

  const load = (quiz, asCopy = false) => {
    setForm({
      ...EMPTY,
      ...quiz,
      id: asCopy ? null : quiz.id,
      timeLimit: Number(quiz.timeLimit) || 0,
      correctAnswer: Number(quiz.correctAnswer) || 1,
    });
    setError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const remove = async (quiz) => {
    if (!(await confirmDialog(`"${quiz.question.slice(0, 40)}" 문제를 삭제할까요?`, "문제 삭제", "삭제", "취소", true))) return;
    const res = await request("deleteQuiz", { setName, quizId: quiz.id });
    if (!res.success) return notify(res.message, "삭제 실패");
    if (form.id === quiz.id) setForm(EMPTY);
    await loadSet(setName);
    loadSets();
    return undefined;
  };

  const resetUsage = async () => {
    if (!(await confirmDialog("출제됨 기록을 모두 지울까요?", "출제 기록 초기화"))) return;
    const res = await request("resetUsedQuizHistory");
    if (!res.success) return notify(res.message, "초기화 실패");
    setUsedIds([]);
    return undefined;
  };

  const t = form.quizType;

  return (
    <main className="screen admin">
      <header className="admin-head">
        <button className="btn btn-ghost btn-sm" onClick={onBack}>
          ← 대기실
        </button>
        <h1>문제 관리</h1>
        <span />
      </header>

      <section className="setbar">
        <div className="setbar-pick">
          <span className="eyebrow">문제 세트</span>
          {sets.length > 0 ? (
            <select className="input" value={setName} onChange={(e) => pickSet(e.target.value)} aria-label="문제 세트 선택">
              {sets.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name} ({item.error ? "읽기 오류" : `${item.count}문제`})
                </option>
              ))}
            </select>
          ) : (
            <span className="muted">아직 세트가 없어요</span>
          )}
        </div>
        <div className="setbar-actions">
          <button className="btn btn-primary btn-sm" onClick={createSet}>
            + 새 세트
          </button>
          <button className="btn btn-ghost btn-sm" onClick={renameSet} disabled={!setName}>
            이름 바꾸기
          </button>
          <button className="btn btn-ghost btn-sm danger-text" onClick={deleteSet} disabled={!setName}>
            세트 삭제
          </button>
          <button className="btn btn-ghost btn-sm" onClick={downloadTemplate}>
            엑셀 양식 받기
          </button>
        </div>
        {folder && (
          <p className="setbar-folder" title={folder}>
            엑셀 파일 위치 · {folder}
          </p>
        )}
        {sets.find((item) => item.name === setName)?.error && (
          <p className="form-error setbar-note">{sets.find((item) => item.name === setName).error}</p>
        )}
        {unsupported.map((item) => (
          <p key={item.file} className="form-error setbar-note">
            {item.message}
          </p>
        ))}
      </section>

      {!setName ? (
        <section className="empty-sets">
          <h2>문제 세트를 만들어 시작하세요</h2>
          <p className="muted">
            세트 하나가 엑셀 파일 하나로 저장돼요. 문제 폴더에 엑셀 파일을 직접 넣어도 여기에 나타나요.
          </p>
          <button className="btn btn-primary btn-lg" onClick={createSet}>
            + 새 세트 만들기
          </button>
        </section>
      ) : (
      <div className="editor-grid">
        <section className="editor">
          <div className="editor-title">
            <h2>
              {form.id ? "문제 수정" : "새 문제"} <small className="muted">→ {setName}</small>
            </h2>
            {form.id && (
              <button className="btn btn-ghost btn-sm" onClick={() => setForm(EMPTY)}>
                수정 취소
              </button>
            )}
          </div>

          <div className="segmented">
            {TYPES.map((type) => (
              <button
                key={type}
                type="button"
                className={t === type ? "on" : ""}
                onClick={() => setForm((prev) => ({ ...prev, quizType: type, correctAnswer: 1 }))}
              >
                {QUIZ_TYPE_LABEL[type]}
              </button>
            ))}
          </div>

          <div className="two">
            <label className="field">
              <span>분류</span>
              <input className="input" list="category-list" placeholder="예: 응급처치" maxLength={40} value={form.category} onChange={set("category")} />
              <datalist id="category-list">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
            <label className="field">
              <span>제한시간 (초)</span>
              <input className="input" type="number" min={0} max={300} placeholder="0 = 기본값" value={form.timeLimit} onChange={set("timeLimit")} />
            </label>
          </div>

          <label className="field">
            <span>문제</span>
            <textarea className="input" rows={3} maxLength={1000} placeholder="문제를 입력하세요" value={form.question} onChange={set("question")} />
          </label>

          <div className="field">
            <span>사진 / 동영상</span>
            {form.mediaUrl ? (
              <div className="media-edit">
                {form.mediaType === "video" ? <video src={mediaSrc(form.mediaUrl)} controls /> : <img src={mediaSrc(form.mediaUrl)} alt="" />}
                <button className="btn btn-ghost btn-sm" onClick={() => setForm((prev) => ({ ...prev, mediaUrl: "", mediaType: "" }))}>
                  제거
                </button>
              </div>
            ) : (
              <label className="dropzone">
                <input type="file" accept="image/*,video/*" onChange={(e) => upload(e.target.files?.[0])} disabled={uploading} />
                {uploading ? "올리는 중…" : "파일 선택 (100MB 이하)"}
              </label>
            )}
          </div>

          {t === "multiple" && (
            <div className="field">
              <span>보기 · 정답을 눌러 표시</span>
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className={`choice-edit c${n} ${Number(form.correctAnswer) === n ? "is-answer" : ""}`}>
                  <button type="button" className="key" onClick={() => set("correctAnswer")(n)} aria-label={`${n}번을 정답으로`}>
                    {Number(form.correctAnswer) === n ? "✓" : n}
                  </button>
                  <input className="input" maxLength={200} placeholder={`보기 ${n}`} value={form[`choice${n}`]} onChange={set(`choice${n}`)} />
                </div>
              ))}
            </div>
          )}

          {t === "ox" && (
            <div className="field">
              <span>정답</span>
              <div className="ox-pick">
                {[
                  [1, "O"],
                  [2, "X"],
                ].map(([n, label]) => (
                  <button key={n} type="button" className={`choice c${n} ${Number(form.correctAnswer) === n ? "chosen" : "dim"}`} onClick={() => set("correctAnswer")(n)}>
                    <span className="key">{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {t === "balance" && (
            <div className="field">
              <span>선택지 (정답 없음 · 점수 없음)</span>
              {[1, 2].map((n) => (
                <div key={n} className={`choice-edit c${n}`}>
                  <span className="key">{n === 1 ? "A" : "B"}</span>
                  <input className="input" maxLength={200} placeholder={`선택지 ${n === 1 ? "A" : "B"}`} value={form[`choice${n}`]} onChange={set(`choice${n}`)} />
                </div>
              ))}
            </div>
          )}

          {t === "short" && (
            <label className="field">
              <span>정답</span>
              <input className="input" maxLength={500} placeholder="예: 회복자세 | 회복 자세" value={form.shortAnswer} onChange={set("shortAnswer")} />
              <small className="muted">
                인정할 답이 여러 개면 | 로 구분하세요. 띄어쓰기·문장부호·대소문자는 무시하고 채점해요. 짧은 단어형 정답을 추천해요.
              </small>
            </label>
          )}

          {error && <p className="form-error">{error}</p>}

          <button className={saving ? "btn btn-primary btn-lg is-loading" : "btn btn-primary btn-lg"} onClick={save} disabled={saving || uploading}>
            {saving ? "저장 중…" : form.id ? "수정 저장" : "문제 저장"}
          </button>
        </section>

        <section className="library">
          <div className="library-tools">
            <input className="input" placeholder="검색" value={keyword} onChange={(e) => setKeyword(e.target.value)} />
            <div className="segmented small">
              {[
                ["all", `전체 ${quizzes.length}`],
                ["unused", `미출제 ${quizzes.length - usedCount}`],
                ["used", `출제됨 ${usedCount}`],
              ].map(([key, label]) => (
                <button key={key} type="button" className={filter === key ? "on" : ""} onClick={() => setFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {loadError && <p className="form-error">{loadError}</p>}

          {warnings.length > 0 && (
            <details className="warn-box">
              <summary>엑셀 파일에서 확인이 필요한 줄 {warnings.length}개</summary>
              <ul>
                {warnings.map((w) => (
                  <li key={`${w.row}-${w.message}`}>
                    <b className="num">{w.row}번째 줄</b> {w.message}
                  </li>
                ))}
              </ul>
              <p className="muted small">읽지 못한 줄은 지워지지 않고 엑셀 파일에 그대로 남아 있어요.</p>
            </details>
          )}

          {visible.length === 0 && !loadError && <p className="muted empty-list">{quizzes.length === 0 ? "아직 문제가 없어요. 왼쪽에서 첫 문제를 만들어 보세요." : "조건에 맞는 문제가 없어요."}</p>}

          <ul className="quiz-list">
            {visible.map((quiz) => (
              <li key={quiz.id} className={form.id === quiz.id ? "editing" : ""}>
                <div className="tags">
                  <span className="tag">{QUIZ_TYPE_LABEL[quiz.quizType] || "객관식"}</span>
                  {quiz.category && <span className="tag tag-accent">{quiz.category}</span>}
                  {Number(quiz.timeLimit) > 0 && <span className="tag num">{quiz.timeLimit}s</span>}
                  {quiz.mediaUrl && <span className="tag">{quiz.mediaType === "video" ? "영상" : "사진"}</span>}
                  {usedSet.has(String(quiz.id)) && <span className="tag tag-dim">출제됨</span>}
                </div>
                <p className="q">{quiz.question}</p>
                <p className="a">{answerSummary(quiz)}</p>
                <div className="row-actions">
                  <button className="btn btn-ghost btn-sm" onClick={() => load(quiz)}>
                    수정
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => load(quiz, true)}>
                    복사
                  </button>
                  <button className="btn btn-ghost btn-sm danger-text" onClick={() => remove(quiz)}>
                    삭제
                  </button>
                </div>
              </li>
            ))}
          </ul>

          <div className="library-foot">
            <button className="btn btn-ghost btn-sm" onClick={resetUsage}>
              출제 기록 초기화
            </button>
            <span className="muted small num">{quizzes.length}문제</span>
          </div>
        </section>
      </div>
      )}
    </main>
  );
}

export default CreateQuiz;
