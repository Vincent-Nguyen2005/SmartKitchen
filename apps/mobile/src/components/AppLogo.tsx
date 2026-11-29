import React from "react";
import Svg, { Circle, Defs, G, Mask, Path, Rect } from "react-native-svg";
import { BRAND_COLORS, HAT_BAND, HAT_BODY, HAT_CIRCLES, LEAF_PATH, MARK_VIEWBOX, VEIN_PATH, VEIN_WIDTH } from "./brandMark";

type Props = {
  /** Width and height in dp (default 64). */
  size?: number;
  /** Mark colour (default: theme primary). */
  color?: string;
  accessibilityLabel?: string;
};

/**
 * The SmartKitchen mark (chef hat with a leaf, components/brandMark.ts), the same shape as the app icon and splash.
 * Drawn tightly around the mark (no icon background), so `size` is the mark's own size.
 */
export default function AppLogo({ size = 64, color = BRAND_COLORS.primary, accessibilityLabel = "SmartKitchen" }: Props): React.JSX.Element {
  // The mark spans x 280–744, y 285–739 of the 1024 box: crop to it with a little margin.
  const inset = 268;
  const box = MARK_VIEWBOX - 2 * inset;
  return (
    <Svg width={size} height={size} viewBox={`${inset} ${inset} ${box} ${box}`} accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      <Defs>
        <Mask id="appLogoLeafCut" maskUnits="userSpaceOnUse" x="0" y="0" width={MARK_VIEWBOX} height={MARK_VIEWBOX}>
          <Rect x="0" y="0" width={MARK_VIEWBOX} height={MARK_VIEWBOX} fill="#fff" />
          <Path d={LEAF_PATH} fill="#000" />
          <Path d={VEIN_PATH} fill="none" stroke="#fff" strokeWidth={VEIN_WIDTH} strokeLinecap="round" />
        </Mask>
      </Defs>
      <G fill={color}>
        <G mask="url(#appLogoLeafCut)">
          {HAT_CIRCLES.map((circle) => <Circle key={`${circle.cx}-${circle.cy}`} cx={circle.cx} cy={circle.cy} r={circle.r} />)}
          <Rect x={HAT_BODY.x} y={HAT_BODY.y} width={HAT_BODY.width} height={HAT_BODY.height} rx={HAT_BODY.rx} />
        </G>
        <Rect x={HAT_BAND.x} y={HAT_BAND.y} width={HAT_BAND.width} height={HAT_BAND.height} rx={HAT_BAND.rx} />
      </G>
    </Svg>
  );
}
