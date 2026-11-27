/**
 * 画廊作品可视化焦点拾取器：
 * 在预览图上直接点击或拖拽准星，实时计算 focal_x / focal_y（0..100 整数百分比），
 * 并同步展示相片叠裁剪后的局部构图预览。
 */
import { useRef } from "preact/hooks";

export function FocalPointPicker({
  imageUrl,
  focalX,
  focalY,
  onChange,
}: {
  imageUrl: string;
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
          可视化焦点位置：{isCustom ? `${displayX}% / ${displayY}%` : "默认（50% / 25%）"}
        </label>
        {isCustom && (
          <button
            type="button"
            class="adm-btn is-sm is-ghost"
            onClick={() => onChange({ focalX: undefined, focalY: undefined })}
          >
            恢复默认 50/25
          </button>
        )}
      </div>

      {imageUrl ? (
        <div class="adm-row" style="align-items:flex-start;gap:14px">
          <div
            ref={stageRef}
            class="adm-focal-stage"
            style="flex:1;min-width:220px"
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

          <div style="display:flex;flex-direction:column;gap:6px">
            <span class="adm-muted" style="font-size:11px">书桌卡片裁剪效果</span>
            <div class="adm-focal-preview">
              <img src={imageUrl} alt="" style={`object-position:${displayX}% ${displayY}%`} />
            </div>
          </div>
        </div>
      ) : (
        <p class="adm-muted" style="margin:0">请先选择作品图片，即可点击设置可视化焦点。</p>
      )}
    </div>
  );
}
