/**
 * 画廊作品可视化焦点拾取器：
 * 在预览图上点击或拖拽准星，右侧实时预览书桌拍立得相片叠的真实裁切效果。
 */
import { useRef } from "preact/hooks";

export function FocalPointPicker({
  imageUrl,
  artistName,
  focalX,
  focalY,
  onChange,
}: {
  imageUrl: string;
  artistName?: string;
  focalX: number | undefined;
  focalY: number | undefined;
  onChange: (next: { focalX: number | undefined; focalY: number | undefined }) => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const displayX = focalX ?? 50;
  const displayY = focalY ?? 25;
  const isCustom = focalX !== undefined || focalY !== undefined;

  function updateFromPointer(clientX: number, clientY: number) {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 100)));
    const y = Math.max(0, Math.min(100, Math.round(((clientY - rect.top) / rect.height) * 100)));
    onChange({ focalX: x, focalY: y });
  }

  return (
    <div class="adm-field is-full">
      <div class="adm-toolbar" style="margin-bottom:6px">
        <label style="margin:0">
          画面焦点位置 <span class="adm-focal-coord">{displayX}% · {displayY}%</span>
        </label>
        {isCustom && (
          <button
            type="button"
            class="adm-btn is-xs is-ghost"
            onClick={() => onChange({ focalX: undefined, focalY: undefined })}
          >
            恢复默认焦点
          </button>
        )}
      </div>

      {imageUrl ? (
        <div class="adm-focal-layout">
          <div
            ref={stageRef}
            class="adm-focal-stage"
            data-focal-stage
            onPointerDown={(e) => {
              draggingRef.current = true;
              (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
              updateFromPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return;
              updateFromPointer(e.clientX, e.clientY);
            }}
            onPointerUp={(e) => {
              draggingRef.current = false;
              if ((e.currentTarget as HTMLDivElement).hasPointerCapture(e.pointerId)) {
                (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
              }
            }}
          >
            <img src={imageUrl} alt="点击设置展示焦点" />
            <span
              class="adm-focal-marker"
              style={`left:${displayX}%;top:${displayY}%`}
              aria-hidden="true"
            />
          </div>

          <div class="adm-focal-polaroid-wrap">
            <span class="adm-muted" style="font-size:11px">书桌拍立得预览</span>
            <div class="adm-live-polaroid-mini">
              <div class="adm-live-polaroid-frame">
                <img src={imageUrl} alt="" style={`object-position:${displayX}% ${displayY}%`} />
              </div>
              <div class="adm-live-polaroid-cap">
                <span>{artistName?.trim() ? `by ${artistName.trim()}` : "by xxx"}</span>
                <em>01 / 09</em>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <p class="adm-muted" style="margin:0">选择图片后，点击画面任意位置即可微调裁切重心。</p>
      )}
    </div>
  );
}
