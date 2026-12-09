import { Grid } from "antd";

/** 화면 폭이 md(768px) 미만이면 true. 표 대신 카드 목록 등 모바일 전용 UI를 고를 때 쓴다. */
export function useIsMobile(): boolean {
  const screens = Grid.useBreakpoint();
  return !screens.md;
}
