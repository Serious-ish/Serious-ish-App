import Svg, { Path } from 'react-native-svg';

// The few line icons the deck draws itself, from its own paths and
// weights. Everything else is Phosphor (icons.ts, FE-03).
const icons = {
  back: { d: 'm14.5 5.5-7 6.5 7 6.5', width: 1.8 },
  next: { d: 'm9.5 5.5 7 6.5-7 6.5', width: 2 },
  down: { d: 'm6 9 6 6 6-6', width: 2.2 },
  plus: { d: 'M12 5.5v13M5.5 12h13', width: 2 },
  lines: { d: 'M8 7h8M8 12h8M8 17h8', width: 1.8 },
  info: {
    d: 'M20.6 12a8.6 8.6 0 1 1-17.2 0 8.6 8.6 0 1 1 17.2 0ZM12 11v5.4M12 7.6h.01',
    width: 1.8,
  },
  pin: {
    d: 'M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11ZM14.4 10a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 1 1 4.8 0Z',
    width: 1.8,
  },
  lock: {
    d: 'M7.2 10.6h9.6a2.6 2.6 0 0 1 2.6 2.6v4.6a2.6 2.6 0 0 1-2.6 2.6H7.2a2.6 2.6 0 0 1-2.6-2.6v-4.6a2.6 2.6 0 0 1 2.6-2.6ZM8.4 10.6V8a3.6 3.6 0 0 1 7.2 0v2.6',
    width: 1.6,
  },
  // Heavier or drawn only on Edit profile and the Profile tab.
  plusBold: { d: 'M12 5v14M5 12h14', width: 2.6 },
  remove: { d: 'M6 6l12 12M18 6 6 18', width: 2.6 },
  lockBold: {
    d: 'M7.2 10.6h9.6a2.6 2.6 0 0 1 2.6 2.6v4.6a2.6 2.6 0 0 1-2.6 2.6H7.2a2.6 2.6 0 0 1-2.6-2.6v-4.6a2.6 2.6 0 0 1 2.6-2.6ZM8.4 10.6V8a3.6 3.6 0 0 1 7.2 0v2.6',
    width: 2.1,
  },
  edit: { d: 'M4.5 19.5h15M6 15.8l9.3-9.3a2 2 0 0 1 2.8 2.8L8.8 18.6l-3.6.7Z', width: 1.6 },
  editBold: { d: 'M4.5 19.5h15M6 15.8l9.3-9.3a2 2 0 0 1 2.8 2.8L8.8 18.6l-3.6.7Z', width: 2 },
  // The match screen's time left.
  clock: { d: 'M20.6 12a8.6 8.6 0 1 1-17.2 0 8.6 8.6 0 1 1 17.2 0ZM12 7.5v4.8l3 1.8', width: 1.9 },
  // Discover's header.
  rewind: { d: 'M4 5v5h5M4.6 10a8 8 0 1 1 1.4 7', width: 1.7 },
  filters: {
    d: 'M4 7h10M18 7h2M4 17h4M12 17h8M18.1 7a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 1 1 4.2 0ZM12.1 17a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 1 1 4.2 0Z',
    width: 1.7,
  },
  flag: { d: 'M5 21V4.5h10l-1 3h6l-1.5 6H15l1 3H5', width: 1.7 },
  check: { d: 'm5.5 12.5 4.2 4.2L18.5 8', width: 3 },
  // Contact information.
  mail: {
    d: 'M6.1 5.5h11.8a2.6 2.6 0 0 1 2.6 2.6v7.8a2.6 2.6 0 0 1-2.6 2.6H6.1a2.6 2.6 0 0 1-2.6-2.6V8.1a2.6 2.6 0 0 1 2.6-2.6ZM4.5 7l7.5 5.6L19.5 7',
    width: 1.6,
  },
  phone: {
    d: 'M9.1 2.8h5.8a2.6 2.6 0 0 1 2.6 2.6v13.2a2.6 2.6 0 0 1-2.6 2.6H9.1a2.6 2.6 0 0 1-2.6-2.6V5.4a2.6 2.6 0 0 1 2.6-2.6ZM10.5 18h3',
    width: 1.6,
  },
  shield: {
    d: 'M12 3 4.6 5.8v5.4c0 4.6 3.1 8.2 7.4 9.8 4.3-1.6 7.4-5.2 7.4-9.8V5.8ZM9.2 12l2.1 2.1 4-4.2',
    width: 1.9,
  },
} as const;

type Props = {
  name: keyof typeof icons;
  size: number;
  color: string;
  // Where the deck draws the same icon at another weight.
  weight?: number;
};

export function LineIcon({ name, size, color, weight }: Props) {
  const { d, width } = icons[name];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path
        d={d}
        stroke={color}
        strokeWidth={weight ?? width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
