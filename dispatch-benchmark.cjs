const dispatch = require('./dist/dispatch.js');

const seeds = [901, 1979, 3067, 4483, 5737, 6971];
const references = ['fixed', 'rule', 'without'];
const conditions = [];

for (const [weekday] of dispatch.weekdayNames.entries()) {
  for (const hour of dispatch.startHours) {
    for (const waveAt of dispatch.waveStarts) {
      for (const capture of dispatch.captureRates) {
        for (const seed of seeds) {
          const comparison = dispatch.compare('surge', [], { id: 1, start: 0, weekday, hour, waveAt, capture, seed });
          const ranks = Object.fromEntries(references.map(reference =>
            [reference, Math.sign(dispatch.rankOutcomes(comparison.withRequests, comparison[reference]))]));
          conditions.push({ waveAt, capture, ranks });
        }
      }
    }
  }
}

function summarize(group) {
  return {
    cases: group.length,
    ...Object.fromEntries(references.map(reference => [reference, {
      wins: group.filter(item => item.ranks[reference] < 0).length,
      ties: group.filter(item => item.ranks[reference] === 0).length,
      losses: group.filter(item => item.ranks[reference] > 0).length,
    }])),
  };
}

const { summary, people, ...demo } = dispatch.compare('surge');
console.log(JSON.stringify({
  demo: { ...demo, fixtureRequests: summary.fixture, parameters: dispatch.defaultSample },
  all: summarize(conditions),
  coverage: dispatch.captureRates.map(capture => ({ capture, ...summarize(conditions.filter(row => row.capture === capture)) })),
  waves: dispatch.waveStarts.map(waveAt => ({ waveAt, ...summarize(conditions.filter(row => row.waveAt === waveAt)) })),
}, null, 2));
