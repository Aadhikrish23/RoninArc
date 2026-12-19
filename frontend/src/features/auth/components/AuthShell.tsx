import { DarkMode } from "@chakra-ui/react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Outlet, useLocation } from "../../../shared/runtime/router";
import { createAuthScene, type Mode } from "./authScene";
import "./AuthShell.css";

/** Log in and sign up share this: the form changes sides and the picture changes with it. */
export default function AuthShell() {
  const mode: Mode = useLocation().pathname.toLowerCase() === "/signup" ? "signup" : "login";
  const stage = useRef<HTMLDivElement>(null);
  const artIn = useRef<HTMLCanvasElement>(null);
  const artUp = useRef<HTMLCanvasElement>(null);
  const column = useRef<HTMLElement>(null);
  const scene = useRef<ReturnType<typeof createAuthScene> | null>(null);
  const firstMode = useRef(mode);
  const lastLeft = useRef<number | null>(null);

  useEffect(() => {
    scene.current = createAuthScene(stage.current!, artIn.current!, artUp.current!, column.current!, firstMode.current);
    return () => scene.current?.dispose();
  }, []);

  // Slide the form from the side it was on.
  useLayoutEffect(() => {
    const el = column.current!;
    el.getAnimations().forEach((a) => a.cancel());
    const left = el.offsetLeft;
    const dx = lastLeft.current === null ? 0 : lastLeft.current - left;
    lastLeft.current = left;
    scene.current?.setMode(mode);
    if (dx && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.animate(
        [{ translate: `${dx}px 0`, opacity: 0.2 }, { translate: "0 0", opacity: 1 }],
        { duration: 850, easing: "cubic-bezier(.7,0,.2,1)" },
      );
    }
  }, [mode]);

  return (
    <DarkMode>
      <div className={`auth ${mode}`} onInput={() => scene.current?.gust(0.28)}>
        <div className="auth-stage" ref={stage} aria-hidden="true">
          <canvas className="art-in" ref={artIn} />
          <canvas className="art-up" ref={artUp} />
        </div>
        <main ref={column}>
          <div className="auth-brand">
            <img src={`${import.meta.env.BASE_URL}logo-mark.png`} alt="" />
            RoninArc
          </div>
          <div className="auth-sheet">
            <Outlet />
          </div>
        </main>
      </div>
    </DarkMode>
  );
}
