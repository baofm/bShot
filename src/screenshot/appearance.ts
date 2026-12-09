export interface Appearance { radius: number; border: number }
export const defaultAppearance = (border = 0): Appearance => ({ radius: 0, border })
// Keep the border geometry and color in sync with screenshot/appearance.rs.
export const borderPadding = (value?: Appearance) => value?.border ?? 0
export function appearanceStyle(value: Appearance, scale: number, width: number, height: number) {
  return {
    borderRadius: `${Math.min(value.radius, width / 2, height / 2) * scale}px`,
    outline: value.border ? `${value.border * scale}px solid #7799bf` : 'none',
  }
}
