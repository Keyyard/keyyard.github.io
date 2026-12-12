import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useHud } from "../../playground/core";
import { getExperience, tierColor } from "../../playground/career";
import { C, FONT_B, FONT_H } from "./ui";

function useIsMobile() {
  const [m, setM] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const f = () => setM(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  return m;
}

export default function CareerCard() {
  const hud = useHud();
  const mobile = useIsMobile();
  const exp = getExperience(hud.activeCareer);
  const color = tierColor(exp?.tier);

  return (
    <AnimatePresence>
      {exp && (
        <motion.div
          key={hud.activeCareer}
          initial={mobile ? { y: -60, opacity: 0 } : { x: 60, opacity: 0 }}
          animate={{ x: 0, y: 0, opacity: 1 }}
          exit={mobile ? { y: -60, opacity: 0 } : { x: 60, opacity: 0 }}
          transition={{ type: "spring", stiffness: 320, damping: 30 }}
          className="pixel-corners"
          style={{
            position: "absolute",
            // under the HUD layer (10) so the HUD time popup opens over the card
            zIndex: 9,
            pointerEvents: "auto",
            ...(mobile
              ? // phones: under the top bar and the lap pill (top 56), clear of the joystick / buttons at the bottom
                { left: 8, right: 8, top: 96, maxHeight: "40vh", overflow: "hidden" }
              : { right: 16, top: "50%", marginTop: -160, maxWidth: 380, width: "calc(100% - 32px)" }),
            background: "rgba(13,13,18,0.92)",
            border: `2px solid ${color}`,
            boxShadow: `0 0 18px ${color}55`,
            padding: mobile ? "0.5rem 0.8rem" : "0.9rem 1.1rem",
            color: C.text,
            fontFamily: FONT_B,
          }}
        >
          <div style={{ fontFamily: FONT_H, fontSize: mobile ? "1.6rem" : "2rem", lineHeight: 1.05, color }}>{exp.title}</div>
          <div style={{ fontSize: "1.35rem", marginTop: 2 }}>
            {exp.company_url ? (
              <a href={exp.company_url} target="_blank" rel="noopener noreferrer" style={{ color: C.glow, textDecoration: "underline" }}>
                {exp.company_name}
              </a>
            ) : (
              exp.company_name
            )}
          </div>
          <div style={{ fontSize: "1.1rem", color: C.dim, marginTop: 2 }}>{exp.date}</div>
          <ul style={{ margin: "0.6rem 0 0", paddingLeft: "1.1rem", fontSize: "1.15rem", lineHeight: 1.15, color: C.text, listStyle: "square" }}>
            {(mobile ? exp.details.slice(0, 1) : exp.details).map((d, i) => (
              <li key={i} style={{ marginBottom: 4 }}>
                {d}
              </li>
            ))}
          </ul>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
