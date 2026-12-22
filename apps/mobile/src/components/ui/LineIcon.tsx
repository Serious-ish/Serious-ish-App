import Svg, { Path } from 'react-native-svg';

// The few line icons the deck draws itself on sign-up and profile steps, from its own paths and
// weights. Everything else is Phosphor (icons.ts, FE-03).
const icons = {
  back: { d: 'm14.5 5.5-7 6.5 7 6.5', width: 1.8 },
  next: { d: 'm9.5 5.5 7 6.5-7 6.5', width: 2 },
  down: { d: 'm6 9 6 6 6-6', width: 2.2 },
  plus: { d: 'M12 5.5v13M5.5 12h13', width: 2 },
  lines: { d: 'M8 7h8M8 12h8M8 17h8', width: 1.8 },
  check: { d: 'm5.5 12.5 4.2 4.2L18.5 8', width: 3 },
} as const;

type Props = { name: keyof typeof icons; size: number; color: string };

export function LineIcon({ name, size, color }: Props) {
  const { d, width } = icons[name];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d={d} stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
