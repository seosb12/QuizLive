import { useEffect, useState } from "react";
import { request } from "../socket";
import { confirmDialog } from "../utils/dialog";

const RULES = {
  questionTime: [5, 300, "제한시간은 5~300초"],
  maxPlayers: [1, 1000, "최대 인원은 1~1000명"],
  autoRevealDelay: [0, 60, "자동 정답 공개 대기는 0~60초"],
  autoNextDelay: [1, 60, "자동 넘김 대기는 1~60초"],
  baseScore: [1, 10000, "기본 점수는 1~10000점"],
  speedBonusMax: [0, 10000, "속도 보너스는 0~10000점"],
  noSubmitPenalty: [0, 10000, "미제출 감점은 0~10000점"],
  questionLimit: [0, 300, "출제 문제 수는 0~300개"],
  teamCount: [2, 10, "조 수는 2~10개"],
};

// 켜고 끄는 설정에 딸린 숫자 칸: 꺼져 있으면 화면에서 숨기고 검사도 하지 않음
const DEPENDS_ON = {
  autoRevealDelay: "autoReveal",
  autoNextDelay: "autoNext",
  speedBonusMax: "speedBonusEnabled",
  noSubmitPenalty: "noSubmitPenaltyEnabled",
  teamCount: "teamMode",
};

function Toggle({ label, help, checked, onChange }) {
  return (
    <label className="row toggle-row">
      <span>
        <b>{label}</b>
        {help && <small>{help}</small>}
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function NumberRow({ label, help, unit, value, onChange, disabled, error }) {
  return (
    <label className={disabled ? "row disabled" : "row"}>
      <span>
        <b>{label}</b>
        {help && <small>{help}</small>}
        {error && <small className="form-error">{error}</small>}
      </span>
      <span className="num-input">
        <input
          type="number"
          inputMode="numeric"
          className="input"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        <em>{unit}</em>
      </span>
    </label>
  );
}

function GameSettings({ settings, defaults = {}, onSave, onBack }) {
  const [form, setForm] = useState({ ...defaults, ...settings });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [sets, setSets] = useState([]);

  useEffect(() => {
    request("getSets").then((res) => {
      if (res.success) setSets(res.sets);
    });
  }, []);

  const chosen = new Set(form.setNames || []);
  const toggleSet = (name) => {
    const next = new Set(chosen);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setForm((prev) => ({ ...prev, setNames: [...next] }));
  };
  const totalChosen = sets
    .filter((s) => chosen.size === 0 || chosen.has(s.name))
    .reduce((sum, s) => sum + s.count, 0);

  const set = (key) => (value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: "" }));
  };

  const validate = () => {
    const next = {};
    Object.entries(RULES).forEach(([key, [min, max, message]]) => {
      if (DEPENDS_ON[key] && !form[DEPENDS_ON[key]]) return;
      const value = Number(form[key]);
      if (form[key] === "" || !Number.isFinite(value) || value < min || value > max) next[key] = message;
    });
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const save = async () => {
    if (!validate()) return;
    setSaving(true);
    const payload = { ...form };
    Object.entries(RULES).forEach(([key, [min, max]]) => {
      const value = Number(form[key]);
      // 꺼진 설정의 숨은 칸에 잘못된 값이 남아 있으면 기본값으로
      const valid = form[key] !== "" && Number.isFinite(value) && value >= min && value <= max;
      payload[key] = valid ? value : Number(defaults[key] ?? min);
    });
    const ok = await onSave(payload);
    setSaving(false);
    if (ok) onBack();
  };

  const reset = async () => {
    if (await confirmDialog("기본값으로 되돌릴까요? 저장을 눌러야 적용돼요.", "설정 초기화")) {
      setForm({ ...defaults });
      setErrors({});
    }
  };

  return (
    <main className="screen admin">
      <header className="admin-head">
        <button className="btn btn-ghost btn-sm" onClick={onBack}>
          ← 대기실
        </button>
        <h1>게임 설정</h1>
        <span />
      </header>

      <div className="settings">
        <section className="group sets-group">
          <h2>출제할 문제 세트</h2>
          {sets.length === 0 ? (
            <p className="row muted">문제 관리에서 세트를 먼저 만들어 주세요.</p>
          ) : (
            <>
              <p className="row-note">
                {chosen.size === 0 ? "아무것도 고르지 않으면 모든 세트에서 출제해요." : `${chosen.size}개 세트를 골랐어요.`} 지금 출제
                가능한 문제 <b className="num">{totalChosen}</b>개
              </p>
              <div className="set-checks">
                {sets.map((item) => (
                  <label key={item.name} className={chosen.has(item.name) ? "set-check on" : "set-check"}>
                    <input type="checkbox" checked={chosen.has(item.name)} onChange={() => toggleSet(item.name)} />
                    <span className="name">{item.name}</span>
                    <span className="num muted">{item.count}</span>
                  </label>
                ))}
              </div>
              {[...chosen].some((n) => !sets.some((s) => s.name === n)) && (
                <p className="form-error row-note">골라둔 세트 중 지금 문제 폴더에 없는 세트가 있어요. 없는 세트는 건너뛰어요.</p>
              )}
            </>
          )}
        </section>

        <section className="group">
          <h2>진행</h2>
          <NumberRow label="기본 제한시간" help="문제별 시간이 없을 때 적용" unit="초" value={form.questionTime} onChange={set("questionTime")} error={errors.questionTime} />
          <Toggle label="자동으로 정답 공개" help="끄면 진행자가 [정답 공개]를 누를 때 공개" checked={form.autoReveal} onChange={set("autoReveal")} />
          {form.autoReveal && (
            <NumberRow label="정답 공개 대기" help="제한시간이 끝나고 몇 초 뒤에 공개할지 (0이면 바로)" unit="초" value={form.autoRevealDelay} onChange={set("autoRevealDelay")} error={errors.autoRevealDelay} />
          )}
          <Toggle label="자동으로 다음 문제" help="정답 공개 후 자동 진행" checked={form.autoNext} onChange={set("autoNext")} />
          {form.autoNext && (
            <NumberRow label="자동 넘김 대기" unit="초" value={form.autoNextDelay} onChange={set("autoNextDelay")} error={errors.autoNextDelay} />
          )}
        </section>

        <section className="group">
          <h2>점수</h2>
          <NumberRow label="정답 점수" unit="점" value={form.baseScore} onChange={set("baseScore")} error={errors.baseScore} />
          <Toggle label="빠른 정답 보너스" help="빨리 맞힐수록 추가 점수" checked={form.speedBonusEnabled} onChange={set("speedBonusEnabled")} />
          {form.speedBonusEnabled && (
            <NumberRow label="최대 보너스" unit="점" value={form.speedBonusMax} onChange={set("speedBonusMax")} error={errors.speedBonusMax} />
          )}
          <Toggle label="미제출 감점" help="밸런스게임에는 적용 안 됨" checked={form.noSubmitPenaltyEnabled} onChange={set("noSubmitPenaltyEnabled")} />
          {form.noSubmitPenaltyEnabled && (
            <NumberRow label="감점" unit="점" value={form.noSubmitPenalty} onChange={set("noSubmitPenalty")} error={errors.noSubmitPenalty} />
          )}
        </section>

        <section className="group">
          <h2>출제</h2>
          <Toggle label="문제 순서 섞기" checked={form.randomQuestionOrder} onChange={set("randomQuestionOrder")} />
          <NumberRow label="출제 문제 수" help="0이면 전체" unit="개" value={form.questionLimit} onChange={set("questionLimit")} error={errors.questionLimit} />
          <Toggle label="이미 낸 문제 제외" checked={form.excludeUsedQuestions} onChange={set("excludeUsedQuestions")} />
          <Toggle label="대기실로 돌아가면 출제 기록 초기화" checked={form.resetUsedQuestionsOnLobby} onChange={set("resetUsedQuestionsOnLobby")} />
        </section>

        <section className="group">
          <h2>입장</h2>
          <NumberRow label="최대 참가자" unit="명" value={form.maxPlayers} onChange={set("maxPlayers")} error={errors.maxPlayers} />
          <Toggle label="게임 중 입장 허용" checked={form.allowLateJoin} onChange={set("allowLateJoin")} />
          <Toggle label="같은 닉네임 허용" checked={form.allowDuplicateNicknames} onChange={set("allowDuplicateNicknames")} />
        </section>

        <section className="group">
          <h2>팀전</h2>
          <Toggle label="팀전 모드" help="참가자가 대기실에서 조를 고르고, 조별 평균 점수로도 순위를 매겨요" checked={form.teamMode} onChange={set("teamMode")} />
          {form.teamMode && (
            <NumberRow label="조 수" help="조를 안 고른 사람은 게임 시작 때 인원이 적은 조로 자동 배정" unit="개" value={form.teamCount} onChange={set("teamCount")} error={errors.teamCount} />
          )}
        </section>
      </div>

      <footer className="admin-foot">
        <button className="btn btn-ghost" onClick={reset}>
          기본값으로
        </button>
        <button className={saving ? "btn btn-primary btn-lg is-loading" : "btn btn-primary btn-lg"} onClick={save} disabled={saving}>
          {saving ? "저장 중…" : "저장"}
        </button>
      </footer>
    </main>
  );
}

export default GameSettings;
