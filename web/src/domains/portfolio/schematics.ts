/**
 * 16:10 定制项目示意画（清透纸感书桌 × 可露希尔卫戍协议风格），
 * 供游客端「可露希尔采购部」项目橱窗与管理后台实时预览共享。
 */

export interface SchematicPreset {
  id: string;
  label: string;
  desc: string;
}

export const SCHEMATIC_PRESETS: readonly SchematicPreset[] = [
  { id: "desk", label: "书桌交互", desc: "终端窗体与拍立得叠" },
  { id: "backend", label: "服务架构", desc: "RPC / PG / R2 拓扑" },
  { id: "k8s", label: "云原生观测", desc: "集群节点与 Pod 面板" },
  { id: "graphics", label: "图形渲染", desc: "PBR 球体与光栅轨迹" },
];

export function buildCoverPoster(proj: string | { schematic?: string } | null | undefined): string {
  const schematic = typeof proj === "string" ? proj : proj?.schematic;

  if (schematic === "backend") {
    return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="bg-be" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--poster-bg1, #eef0ff)"/><stop offset="100%" stop-color="var(--poster-bg2, #e2f3ff)"/>
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#bg-be)"/>
      <g opacity=".42" stroke="#5662f0" stroke-width="1.2" stroke-dasharray="3 4" fill="none">
        <path d="M126 125 H176 V82 H210"/><path d="M126 125 H176 V168 H210"/>
        <path d="M312 82 H340 V125 H362"/><path d="M312 168 H340 V125"/>
      </g>
      <g>
        <rect x="36" y="92" width="90" height="66" rx="10" fill="var(--poster-card, #ffffff)" stroke="#5662f0" stroke-width="1.6"/>
        <rect x="36" y="92" width="90" height="18" rx="10" fill="#5662f0"/>
        <rect x="36" y="102" width="90" height="8" fill="#5662f0"/>
        <circle cx="48" cy="101" r="2.5" fill="#1ed8cc"/><circle cx="57" cy="101" r="2.5" fill="#ff3e9d"/>
        <text x="48" y="131" fill="var(--poster-ink, #1b213b)" font-family="SFMono-Regular,Consolas,monospace" font-size="11" font-weight="700">RPC</text>
        <text x="48" y="146" fill="var(--poster-sub, #6b7499)" font-family="SFMono-Regular,Consolas,monospace" font-size="8.5">PROTOBUF</text>
      </g>
      <g>
        <rect x="210" y="48" width="104" height="66" rx="10" fill="var(--poster-card, #ffffff)" stroke="#4651d8" stroke-width="1.6"/>
        <rect x="210" y="48" width="104" height="5" rx="2.5" fill="#1ed8cc"/>
        <text x="224" y="76" fill="var(--poster-ink, #1b213b)" font-family="SFMono-Regular,Consolas,monospace" font-size="11" font-weight="700">POSTGRES</text>
        <rect x="224" y="86" width="66" height="6" rx="3" fill="var(--poster-bar, #dfe3fc)"/>
        <rect x="224" y="97" width="44" height="6" rx="3" fill="#1ed8cc" opacity=".45"/>
      </g>
      <g>
        <rect x="210" y="136" width="104" height="66" rx="10" fill="var(--poster-card, #ffffff)" stroke="#ff3e9d" stroke-width="1.6"/>
        <rect x="210" y="136" width="104" height="5" rx="2.5" fill="#ff3e9d"/>
        <text x="224" y="164" fill="var(--poster-ink, #1b213b)" font-family="SFMono-Regular,Consolas,monospace" font-size="11" font-weight="700">R2 MEDIA</text>
        <rect x="224" y="174" width="72" height="6" rx="3" fill="#ff3e9d" opacity=".32"/>
        <rect x="224" y="185" width="52" height="6" rx="3" fill="var(--poster-bar, #e5e8ff)"/>
      </g>
      <circle cx="176" cy="125" r="5" fill="#5662f0"/>
      <circle cx="340" cy="125" r="5" fill="#1ed8cc"/>
    </svg>`;
  }

  if (schematic === "k8s") {
    return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="bg-k8s" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--poster-bg2, #e8f7f9)"/><stop offset="100%" stop-color="var(--poster-bg1, #eaeeff)"/>
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#bg-k8s)"/>
      <polygon points="94,70 138,95 138,145 94,170 50,145 50,95" fill="var(--poster-card, #ffffff)" stroke="#1ed8cc" stroke-width="2"/>
      <polygon points="94,86 124,103 124,137 94,154 64,137 64,103" fill="var(--poster-soft, #eef0fe)" stroke="#5662f0" stroke-width="1.4"/>
      <circle cx="94" cy="120" r="10" fill="#5662f0"/><circle cx="94" cy="120" r="4" fill="#1ed8cc"/>
      <g>
        <rect x="164" y="54" width="198" height="142" rx="11" fill="#161b36" stroke="#4651d8" stroke-width="1.6"/>
        <rect x="164" y="54" width="198" height="22" rx="11" fill="#4651d8"/>
        <rect x="164" y="66" width="198" height="10" fill="#4651d8"/>
        <circle cx="179" cy="65" r="3" fill="#1ed8cc"/><circle cx="190" cy="65" r="3" fill="#ff3e9d"/><circle cx="201" cy="65" r="3" fill="#f5cc2e"/>
        <text x="218" y="69" fill="#ffffff" font-family="SFMono-Regular,Consolas,monospace" font-size="9" font-weight="700">PODLENS // WATCH</text>
        <rect x="180" y="92" width="10" height="10" rx="5" fill="#1ed8cc"/>
        <rect x="198" y="94" width="112" height="6" rx="3" fill="#7c8cff" opacity=".8"/>
        <rect x="320" y="94" width="26" height="6" rx="3" fill="#1ed8cc" opacity=".7"/>
        <rect x="180" y="116" width="10" height="10" rx="5" fill="#ff3e9d"/>
        <rect x="198" y="118" width="92" height="6" rx="3" fill="#ff84c0" opacity=".85"/>
        <rect x="320" y="118" width="26" height="6" rx="3" fill="#ff3e9d" opacity=".75"/>
        <rect x="180" y="140" width="10" height="10" rx="5" fill="#1ed8cc"/>
        <rect x="198" y="142" width="104" height="6" rx="3" fill="#7c8cff" opacity=".65"/>
        <rect x="180" y="164" width="166" height="16" rx="5" fill="#232b52"/>
        <rect x="188" y="170" width="84" height="4" rx="2" fill="#1ed8cc"/>
      </g>
    </svg>`;
  }

  if (schematic === "graphics") {
    return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="bg-gfx" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--poster-bg1, #f1edff)"/><stop offset="100%" stop-color="var(--poster-bg2, #e5f4ff)"/>
        </linearGradient>
        <radialGradient id="sphere-pbr" cx="35%" cy="32%" r="65%">
          <stop offset="0%" stop-color="#ffffff"/><stop offset="35%" stop-color="#8b96ff"/>
          <stop offset="78%" stop-color="#404ad8"/><stop offset="100%" stop-color="#222878"/>
        </radialGradient>
      </defs>
      <rect width="400" height="250" fill="url(#bg-gfx)"/>
      <ellipse cx="206" cy="196" rx="86" ry="18" fill="#4651d8" opacity=".18"/>
      <circle cx="200" cy="122" r="78" fill="none" stroke="#6d78ff" stroke-width="1.2" stroke-dasharray="5 5" opacity=".5"/>
      <ellipse cx="200" cy="122" rx="108" ry="34" transform="rotate(-18 200 122)" fill="none" stroke="#1ed8cc" stroke-width="1.8" opacity=".76"/>
      <circle cx="200" cy="122" r="56" fill="url(#sphere-pbr)" stroke="rgba(255,255,255,0.85)" stroke-width="2"/>
      <path d="M168 92 Q200 124 242 98" fill="none" stroke="#ff7cc0" stroke-width="1.5" opacity=".85"/>
      <polygon points="200,72 242,146 158,146" fill="none" stroke="#ffffff" stroke-width="1.2" opacity=".48"/>
      <circle cx="288" cy="76" r="7" fill="#ff3e9d"/>
      <circle cx="114" cy="162" r="6" fill="#1ed8cc"/>
    </svg>`;
  }

  return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="bg-desk" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="var(--poster-bg1, #eef0ff)"/><stop offset="100%" stop-color="var(--poster-bg2, #e5f7f8)"/>
      </linearGradient>
    </defs>
    <rect width="400" height="250" fill="url(#bg-desk)"/>
    <g stroke="#5662f0" stroke-width="1.4" opacity=".32" fill="none">
      <path d="M118 68 Q186 112 292 86"/><path d="M118 68 Q140 144 218 178"/><path d="M292 86 Q254 148 218 178"/>
    </g>
    <g transform="translate(46,44)">
      <rect width="144" height="92" rx="9" fill="#161c38" stroke="#4651d8" stroke-width="1.6"/>
      <rect width="144" height="19" rx="9" fill="#5662f0"/>
      <rect y="11" width="144" height="8" fill="#5662f0"/>
      <rect y="19" width="144" height="2" fill="#ff3e9d"/>
      <text x="12" y="13" fill="#ffffff" font-family="SFMono-Regular,Consolas,monospace" font-size="8" font-weight="800">CLOSURE // ZOOT</text>
      <rect x="14" y="34" width="64" height="6" rx="3" fill="#1ed8cc"/>
      <rect x="14" y="48" width="96" height="5" rx="2.5" fill="#8997ff" opacity=".72"/>
      <rect x="14" y="60" width="78" height="5" rx="2.5" fill="#8997ff" opacity=".48"/>
      <rect x="14" y="73" width="32" height="5" rx="2.5" fill="#ff3e9d"/>
    </g>
    <g transform="translate(232,46) rotate(4)">
      <rect x="6" y="6" width="112" height="122" rx="6" fill="var(--poster-bar, #dfe4fc)" stroke="#6d78d8" stroke-width="1.2" opacity=".7"/>
      <rect width="112" height="122" rx="6" fill="var(--poster-card, #ffffff)" stroke="#5662f0" stroke-width="1.5"/>
      <rect x="9" y="10" width="94" height="82" rx="4" fill="var(--poster-soft, #d9e8ff)"/>
      <circle cx="42" cy="40" r="14" fill="#5662f0" opacity=".32"/>
      <path d="M12 88 L46 52 L72 74 L86 60 L102 88 Z" fill="#5662f0" opacity=".4"/>
      <rect x="14" y="102" width="48" height="5" rx="2.5" fill="var(--poster-bar, #c5ccef)"/>
    </g>
    <g transform="translate(76,154)">
      <rect width="148" height="54" rx="9" fill="var(--poster-card, #ffffff)" stroke="#4651d8" stroke-width="1.5"/>
      <circle cx="32" cy="27" r="18" fill="#1b2247" stroke="#1ed8cc" stroke-width="2"/>
      <circle cx="32" cy="27" r="6" fill="var(--poster-card, #ffffff)"/>
      <rect x="62" y="16" width="66" height="6" rx="3" fill="#5662f0"/>
      <rect x="62" y="29" width="44" height="5" rx="2.5" fill="#ff3e9d" opacity=".74"/>
    </g>
  </svg>`;
}
