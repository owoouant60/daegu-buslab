(function (root) {
  'use strict';

  const statistics = typeof module !== 'undefined' ? require('./demand-data.js') : root.BusDemandStatistics;
  const minute = 1000;
  const cutoff = 5;
  const interval = 15;
  const horizon = 75;
  const operatingMinutes = 30;
  const direction = '도심 방면';
  const stopNames = ['탑승 정류장 A', '탑승 정류장 B'];
  const departures = [6, 30, 59, 70];
  const candidates = [17, 25, 39, 45];
  const fixedDeparture = 39;
  const stopOffsets = [0, 5];
  const seats = 19;
  const weekdayNames = ['월요일', '화요일', '수요일', '목요일', '금요일', '토요일', '일요일'];
  const startHours = [7, 12, 15, 17, 20];
  const waveStarts = [15, 30, 45];
  const captureRates = [10, 35];
  const defaultSample = { weekday: 0, hour: 17, seed: 1843, waveAt: 30, capture: 35 };
  const slotShare = [.20, .29, .31, .20, 0];
  const stopShare = [.66, .34];
  const forecastSamples = 24;
  const weekdayReference = statistics.weekdays.slice(0, 5).reduce((total, count) => total + count, 0) / 5;
  const hourlyTotal = statistics.hourly.reduce((total, count) => total + count, 0);

  const scenarios = {
    regular: { vehicle: true, description: '선택한 요일과 시간대의 통계 비중으로 승객을 배치합니다.' },
    surge: { vehicle: true, wave: true, description: '선택한 시각부터 15분간 환승 인원이 몰리는 상황입니다.' },
    sparse: { vehicle: true, wave: true, silent: true, description: '수요가 몰리지만 시연용 사전 요청은 없는 상황입니다.' },
    unavailable: { vehicle: false, wave: true, description: '가용 예비차나 기사가 없어 기본 배차를 유지하는 상황입니다.' },
  };

  function timeLabel(value, hour = defaultSample.hour) {
    const total = hour * 60 + value;
    return String(Math.floor(total / 60) % 24).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
  }

  function validSample(sample) {
    return Number.isInteger(sample.weekday) && sample.weekday >= 0 && sample.weekday < weekdayNames.length
      && startHours.includes(sample.hour) && Number.isInteger(sample.seed) && sample.seed >= 0 && sample.seed <= 0xffffffff
      && waveStarts.includes(sample.waveAt) && captureRates.includes(sample.capture);
  }

  function randomFrom(seed) {
    let cursor = seed >>> 0;
    return () => {
      cursor = (cursor + 0x6d2b79f5) >>> 0;
      let value = Math.imul(cursor ^ (cursor >>> 15), 1 | cursor);
      value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sampleArrivals(means, seed) {
    const random = randomFrom(seed);
    return means.flatMap((mean, index) => {
      // Poisson counts followed by a random arrival minute in that time slot.
      const limit = Math.exp(-mean);
      let product = random();
      let count = 0;
      while (product > limit) {
        count += 1;
        product *= random();
      }
      const stop = Math.floor(index / slotShare.length);
      const from = (index % slotShare.length) * interval;
      return Array.from({ length: count }, () => ({ stop, minute: from + Math.floor(random() * interval) }));
    }).sort((a, b) => a.minute - b.minute);
  }

  function sampleRequests(people, seed, capture) {
    const random = randomFrom(seed ^ 0x1f2e3d4c);
    const lateShare = .12;
    const cancellationShare = .07;
    const selection = capture / ((1 - lateShare) * (1 - cancellationShare));
    return people.flatMap(person => {
      const selected = random() < selection;
      const late = random() < lateShare;
      const offset = Math.floor(random() * (cutoff - 1));
      const cancelsBeforeCutoff = random() < cancellationShare;
      if (!selected) return [];
      const received = late ? cutoff + offset : Math.min(offset, person.minute);
      const cancelled = !late && cancelsBeforeCutoff ? received + 1 : undefined;
      return [{ stop: person.stop, waiting: person.minute, received, cancelled }];
    });
  }

  function aggregate(records) {
    const counts = Array(stopNames.length * slotShare.length).fill(0);
    let late = 0;
    let cancelled = 0;
    let live = 0;
    let fixture = 0;
    for (const record of records) {
      if (record.received >= cutoff) {
        late += 1;
      } else if (record.cancelled < cutoff) {
        cancelled += 1;
      } else if (record.received >= 0 && record.waiting >= 0 && record.waiting < horizon) {
        counts[record.stop * slotShare.length + Math.floor(record.waiting / interval)] += 1;
        if (record.live) live += 1;
        else fixture += 1;
      }
    }
    const buckets = counts.flatMap((count, index) => count ? [{
      stop: stopNames[Math.floor(index / slotShare.length)],
      from: index % slotShare.length * interval,
      count,
    }] : []);
    return { counts, buckets, late, cancelled, live, fixture, total: live + fixture };
  }

  function serviceDepartures(extra) {
    return extra === null ? departures : [...departures, extra].sort((a, b) => a - b);
  }

  function evaluate(people, extra, until = horizon) {
    const starts = serviceDepartures(extra);
    const queue = people.map(person => ({ ...person, boarded: false }));
    const waits = [];
    let overflow = 0;
    for (const start of starts) {
      let available = seats;
      for (const [stop, offset] of stopOffsets.entries()) {
        const at = start + offset;
        if (at > until) continue;
        const waiting = queue.filter(person => !person.boarded && person.stop === stop && person.minute <= at);
        const boarding = waiting.slice(0, available);
        overflow = Math.max(overflow, waiting.length - boarding.length);
        for (const person of boarding) {
          person.boarded = true;
          waits.push(at - person.minute);
        }
        available -= boarding.length;
      }
    }
    waits.sort((a, b) => a - b);
    return {
      extra, boarded: waits.length,
      waiting: people.filter(person => person.minute <= until).length - waits.length,
      missing: people.length - waits.length, overflow, operating: starts.length * operatingMinutes,
      p90: waits.length ? waits[Math.ceil(waits.length * .9) - 1] : null,
      mean: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0,
    };
  }

  function nextServiceMinute(extra, current) {
    const events = serviceDepartures(extra).flatMap(start => stopOffsets.map(offset => start + offset));
    if (extra !== null) events.push(extra + operatingMinutes);
    return Math.min(horizon, ...events.filter(event => event > current));
  }

  function rankOutcomes(first, second) {
    return first.missing - second.missing || (first.p90 ?? horizon) - (second.p90 ?? horizon);
  }

  function forecastOutcomes(samples, extra) {
    const outcome = { extra, score: 0, p90: 0, overflow: 0, missing: 0 };
    for (const people of samples) {
      const result = evaluate(people, extra);
      const wait = result.p90 ?? (people.length ? horizon : 0);
      outcome.p90 += wait / samples.length;
      outcome.overflow += result.overflow / samples.length;
      outcome.missing += result.missing / samples.length;
      outcome.score += (result.missing * 40 + result.overflow * 5 + wait + result.mean * .2) / samples.length;
    }
    return outcome;
  }

  function forecastDays(means) {
    return Array.from({ length: forecastSamples }, (_, index) => sampleArrivals(means, 35291 + index * 7919));
  }

  function recommend(samples) {
    return candidates.map(extra => forecastOutcomes(samples, extra)).sort((a, b) => a.score - b.score)[0];
  }

  function totalsBySlot(counts) {
    return slotShare.map((_, slot) => counts[slot] + counts[slot + slotShare.length]);
  }

  function simpleRule(counts) {
    const totals = totalsBySlot(counts);
    const target = (totals.indexOf(Math.max(...totals)) + .5) * interval;
    return candidates.reduce((nearest, extra) => Math.abs(extra - target) < Math.abs(nearest - target) ? extra : nearest);
  }

  function compare(key, requests = [], window = { id: 1, start: 0 }) {
    const scenario = scenarios[key];
    const { weekday, hour, seed, waveAt, capture } = { ...defaultSample, ...window };
    const hourShare = statistics.hourly[hour] / hourlyTotal;
    const weekdayFactor = statistics.weekdays[weekday] / weekdayReference;
    const normalHourly = 44 * weekdayFactor * statistics.hourly[hour] / statistics.hourly[defaultSample.hour];
    const normal = stopShare.flatMap(share => slotShare.map(slot => normalHourly * share * slot));
    const actual = normal.map((mean, index) => mean + (scenario.wave && index % slotShare.length * interval === waveAt
      ? 25 * stopShare[Math.floor(index / slotShare.length)] : 0));
    const people = sampleArrivals(actual, seed);
    const live = requests.filter(request => request.windowId === window.id).map(request => ({
      stop: 0, live: true,
      received: (request.createdAt - window.start) / minute,
      waiting: ((request.waitingAt ?? request.createdAt) - window.start) / minute,
      cancelled: request.cancelledAt === null ? undefined : (request.cancelledAt - window.start) / minute,
    }));
    const captureFraction = capture / 100;
    const summary = aggregate([...(scenario.silent ? [] : sampleRequests(people, seed, captureFraction)), ...live]);
    const signalWeight = captureFraction / (captureFraction + .25);
    const forecast = summary.total
      ? normal.map((prior, index) => Math.max(prior * .75,
        (1 - signalWeight) * prior + signalWeight * summary.counts[index] / captureFraction))
      : normal;
    const normalDays = forecastDays(normal);
    const signalDays = forecast === normal ? normalDays : forecastDays(forecast);
    const without = scenario.vehicle ? recommend(normalDays).extra : null;
    const withRequests = scenario.vehicle && summary.total ? recommend(signalDays) : null;
    const plan = withRequests ?? (without === null ? null : forecastOutcomes(normalDays, without));
    const baseForecast = forecastOutcomes(signalDays, null);
    const normalSlots = totalsBySlot(normal);
    const predictedSlots = totalsBySlot(forecast);
    const increases = predictedSlots.map((count, index) => count - normalSlots[index]);
    const peak = increases.indexOf(Math.max(...increases));
    const surge = increases[peak] >= 6 && predictedSlots[peak] >= normalSlots[peak] * 1.4;
    const capacityRisk = baseForecast.overflow >= 3 || baseForecast.missing >= 2;
    const longWait = baseForecast.p90 >= 24 && predictedSlots.some(count => count >= 11);
    const proposal = plan && (surge || capacityRisk || longWait) && plan.score + 2 < baseForecast.score
      ? {
        extra: plan.extra, end: plan.extra + operatingMinutes, surge, capacityRisk, longWait,
        from: peak * interval, predicted: Math.round(predictedSlots[peak]), usual: Math.round(normalSlots[peak]),
        overflow: Math.round(baseForecast.overflow), baseWait: Math.round(baseForecast.p90), extraWait: Math.round(plan.p90),
      }
      : null;
    const sample = slotShare.slice(0, 4).map((_, index) => {
      const from = index * interval;
      const counts = stopNames.map((_, stop) => people.filter(person =>
        person.stop === stop && person.minute >= from && person.minute < from + interval).length);
      return { from, counts };
    });
    return {
      fixed: evaluate(people, scenario.vehicle ? fixedDeparture : null),
      rule: evaluate(people, scenario.vehicle ? simpleRule(summary.total ? summary.counts : normal) : null),
      without: evaluate(people, without),
      withRequests: evaluate(people, plan?.extra ?? null),
      baseline: evaluate(people, null),
      count: people.length, people, sample, summary, proposal, hourShare, weekdayFactor,
    };
  }

  const api = {
    scenarios, cutoff, minute, interval, horizon, operatingMinutes, seats, direction, stopNames,
    departures, candidates, fixedDeparture, weekdayNames, startHours, waveStarts, captureRates, defaultSample,
    validSample, timeLabel, compare, evaluate, rankOutcomes, nextServiceMinute,
  };
  if (typeof module !== 'undefined') module.exports = api;
  else root.BusDispatch = api;
}(globalThis));
