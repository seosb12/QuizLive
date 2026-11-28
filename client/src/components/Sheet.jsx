import { useEffect } from "react";

// 화면 위에 띄우는 패널 (문제 미리보기, 문제별 정답률)
// 바깥을 누르거나 Esc를 누르면 닫힘
function Sheet({ title, subtitle, onClose, actions, children }) {
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="muted small">{subtitle}</p>}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            닫기
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {actions && <footer className="sheet-foot">{actions}</footer>}
      </section>
    </div>
  );
}

export default Sheet;
