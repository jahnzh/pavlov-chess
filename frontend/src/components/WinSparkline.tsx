import React from 'react';

interface WinSparklineProps {
  points?: number[];
  result?: 'win' | 'loss' | 'draw';
  width?: number;
  height?: number;
  className?: string;
}

export const WinSparkline: React.FC<WinSparklineProps> = ({
  points = [],
  result = 'draw',
  width = 104,
  height = 28,
  className = '',
}) => {
  if (!points || points.length < 2) {
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className={`shrink-0 opacity-40 ${className}`}
        aria-hidden="true"
      >
        <line
          x1={0}
          y1={height / 2}
          x2={width}
          y2={height / 2}
          stroke="var(--chart-grid, rgba(255,255,255,0.18))"
          strokeDasharray="2 3"
        />
      </svg>
    );
  }

  const padY = 3;
  const innerH = height - padY * 2;
  const stroke =
    result === 'win' ? '#34d399' : result === 'loss' ? '#fb7185' : '#94a3b8';

  const coords = points.map((v, i) => {
    const x = (i / Math.max(1, points.length - 1)) * width;
    const clamped = Math.max(0, Math.min(100, v));
    const y = padY + ((100 - clamped) / 100) * innerH;
    return [x, y] as const;
  });

  const lineD = coords
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <line
        x1={0}
        y1={height / 2}
        x2={width}
        y2={height / 2}
        stroke="var(--chart-grid, rgba(255,255,255,0.11))"
        strokeDasharray="2 3"
      />
      <path
        d={lineD}
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
