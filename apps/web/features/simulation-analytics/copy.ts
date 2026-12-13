// The words the dashboard cards show.
export const analyticsCopy = {
  preference: {
    board: {
      vsPrior: 'vs prior period',
      points: (points: number) =>
        `${points > 0 ? '↑' : '↓'} ${String(Math.abs(points))} pts`,
    },
  },
} as const;
