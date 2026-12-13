import { useEffect, useState } from "react";

export function useModalPresence(open: boolean, closeDurationMs = 190) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    setVisible(false);
    if (!rendered) return;
    const timer = window.setTimeout(() => {
      setRendered(false);
    }, closeDurationMs);
    return () => window.clearTimeout(timer);
  }, [open, closeDurationMs, rendered]);

  return { rendered, visible };
}
