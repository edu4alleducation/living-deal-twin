import Image from "next/image";

import styles from "./intelligence-art.module.css";

/** Overseas-market context; decorative imagery never supplies company facts. */
export function WorkspaceAtmosphere({ className = "", lowerGlobe = false }: { className?: string; lowerGlobe?: boolean }) {
  return <div className={`${styles.atmosphere} ${className}`} aria-hidden="true">
    <div className={styles.globe}><Image src="/artwork/globe.webp" alt="" fill sizes="(max-width: 720px) 760px, 1100px" priority /></div>
    {lowerGlobe ? <div className={styles.lowerGlobe}><Image src="/artwork/globe.webp" alt="" fill sizes="1100px" /></div> : null}
    <svg className={styles.wave} viewBox="0 0 1600 430" preserveAspectRatio="xMidYMid slice" focusable="false">
      {Array.from({ length: 22 }, (_, row) => <path key={row} d={`M-48 ${190 + row * 4}C203 ${123 + row * 4} 347 ${184 + row * 4} 535 ${236 + row * 3}s344 ${60 - row} 568 ${-32 - row * 2} 366 ${-105 + row} 545 ${-26 + row}`} />)}
    </svg>
  </div>;
}
