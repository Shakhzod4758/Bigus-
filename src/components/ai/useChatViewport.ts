// Phone layout of the BIGUS AI page: the chat is pinned between the top bar and the bottom menu
// (like a messenger), and when the on-screen keyboard opens it follows the VISIBLE part of the
// screen (visualViewport), so the input field and the last messages stay in view — on iPhone too,
// where the keyboard does not resize the page. Desktop (≥1024 px) is not touched.
import { useEffect, useState } from 'react';

export type ChatViewport = { mobile: boolean; kb: boolean; top: number; height: number };

const typing = (el: Element | null) =>
  !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'range'].includes((el as HTMLInputElement).type)));

export function useChatViewport(active: boolean): ChatViewport {
  const [s, set] = useState<ChatViewport>({ mobile: false, kb: false, top: 0, height: 0 });
  useEffect(() => {
    if (!active) return;
    const mq = window.matchMedia('(max-width: 1023px)');
    const vv = window.visualViewport;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const height = vv ? vv.height : window.innerHeight;
        const top = vv ? vv.offsetTop : 0;
        const zoomed = vv ? Math.abs(vv.scale - 1) > 0.05 : false;
        const kb = mq.matches && !zoomed && typing(document.activeElement) && window.innerHeight - height > 120;
        set(p => (p.mobile === mq.matches && p.kb === kb && p.top === top && p.height === height ? p : { mobile: mq.matches, kb, top, height }));
      });
    };
    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    mq.addEventListener?.('change', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    // the page behind the pinned chat must not scroll (no jumps when the keyboard opens)
    const html = document.documentElement;
    const lock = () => { html.style.overflow = mq.matches ? 'hidden' : ''; };
    lock(); mq.addEventListener?.('change', lock);
    return () => {
      cancelAnimationFrame(raf);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      mq.removeEventListener?.('change', update);
      mq.removeEventListener?.('change', lock);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
      html.style.overflow = '';
    };
  }, [active]);
  return s;
}
