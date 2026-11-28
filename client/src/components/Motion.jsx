import { useEffect, useRef, useState } from "react";

// ─────────────────────────────────────────────
// 움직임 작은 부품들 (UI 이름은 "UI 용어 45개" 기준)
// ─────────────────────────────────────────────

// input shake: trigger 숫자가 바뀔 때마다 0.45초 동안 true (틀렸을 때 칸을 좌우로 흔들기)
export function useShake(trigger) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!trigger) return undefined;
    setOn(true);
    const timer = setTimeout(() => setOn(false), 450);
    return () => clearTimeout(timer);
  }, [trigger]);
  return on;
}

// count up: 숫자가 이전 값에서 새 값까지 좌르륵 올라감 (점수·순위 발표용)
export function CountUp({ value, duration = 900, className = "num" }) {
  const target = Number(value) || 0;
  const [shown, setShown] = useState(0);
  const fromRef = useRef(0);

  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const from = fromRef.current;
    if (reduce || from === target) {
      fromRef.current = target;
      setShown(target);
      return undefined;
    }
    let frame;
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 3; // 처음엔 빠르게, 끝에서 천천히 멈춤
      setShown(Math.round(from + (target - from) * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
      else fromRef.current = target;
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      fromRef.current = target;
    };
  }, [target, duration]);

  return <span className={className}>{shown}</span>;
}

// dot loader: 점 세 개가 차례로 통통 (기다리는 중 표시)
export function Dots() {
  return (
    <span className="dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

// success check: 원과 체크가 그려지며 완료를 알림 (답 제출 완료)
export function SuccessCheck({ size = 56 }) {
  return (
    <svg className="success-check" width={size} height={size} viewBox="0 0 52 52" aria-hidden="true">
      <circle className="success-check-circle" cx="26" cy="26" r="23" />
      <path className="success-check-mark" d="M15 27 l7 7 l15 -16" />
    </svg>
  );
}

// OTP input: 참여코드 6자리를 칸마다 한 자리씩 보여줌
// 실제 입력은 투명한 입력칸 하나가 받아서 붙여넣기·지우기·휴대폰 자동완성이 그대로 동작
export function CodeInput({ value, onChange, length = 6, shake = 0, inputRef, label = "참여코드" }) {
  const [focused, setFocused] = useState(false);
  const shaking = useShake(shake);
  const digits = Array.from({ length }, (_, i) => value[i] || "");
  const active = Math.min(value.length, length - 1);

  return (
    <div className={shaking ? "code-input shake" : "code-input"}>
      <input
        ref={inputRef}
        className="code-input-real"
        inputMode="numeric"
        autoComplete="one-time-code"
        aria-label={label}
        maxLength={length}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, length))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      {digits.map((d, i) => (
        <span key={i} className={["code-box", "num", d && "filled", focused && i === active && "active"].filter(Boolean).join(" ")}>
          {d}
        </span>
      ))}
    </div>
  );
}
