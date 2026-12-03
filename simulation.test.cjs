const assert = require('node:assert/strict');
const test = require('node:test');
const sim = require('./dist/simulation.js');

const [first, second] = sim.trips;
const initialTime = 10_000;
const firstId = '1'.repeat(24);
const secondId = '2'.repeat(24);

function apply(state, action, now = initialTime) {
  const result = sim.transition(state, action, now);
  assert.ok(result.state, result.error);
  return result.state;
}

function paused() {
  return apply(sim.initialState(1, initialTime), { type: 'set-running', running: false });
}

function reserve(id = firstId, trip = first) {
  return { type: 'reserve', id, tripId: trip.id, destination: sim.destinations[1], channel: 'kiosk' };
}

test('only the selected terminal confirms receipt, even after resending the same request', () => {
  let state = apply(paused(), reserve());
  assert.equal(sim.deliveryState(state.requests[0], 0, initialTime), 'pending');
  assert.equal(apply(state, { type: 'driver-receive', tripId: second.id, ids: [firstId] }), state);
  const timeout = initialTime + sim.retryWait;
  assert.equal(sim.deliveryState(state.requests[0], 0, timeout), 'unconfirmed');
  state = apply(state, { type: 'retry', id: firstId }, timeout);
  assert.equal(sim.deliveryState(state.requests[0], 0, timeout), 'pending');
  assert.equal(state.requests[0].attempts, 2);
  assert.equal(apply(state, reserve(), timeout), state);
  const receive = { type: 'driver-receive', tripId: first.id, ids: [firstId, firstId] };
  state = apply(state, receive, timeout);
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].id, firstId);
  assert.equal(sim.deliveryState(state.requests[0], 0, timeout), 'received');
  assert.equal(apply(state, receive, timeout + 10), state);
});

test('cancelled or departed requests cannot be confirmed by the terminal', () => {
  const initial = apply(paused(), reserve());
  const receive = { type: 'driver-receive', tripId: first.id, ids: [firstId] };
  const cancelled = apply(initial, { type: 'cancel', id: firstId });
  assert.equal(apply(cancelled, receive), cancelled);
  const departed = { ...initial, clock: { elapsed: initial.requests[0].boardAt + sim.stopInterval, startedAt: null } };
  assert.equal(apply(departed, receive), departed);
  assert.ok(sim.transition(departed, { type: 'retry', id: firstId }, initialTime).error);
});

test('a rider can cancel until the bus leaves the stop while another rider stays on the list', () => {
  let state = apply(paused(), { ...reserve(), channel: 'mobile' });
  state = apply(state, reserve(secondId));
  const arrival = state.requests[0].boardAt;
  const atStop = { ...state, clock: { elapsed: arrival, startedAt: null } };
  assert.equal(sim.requestStage(atStop.requests[0], arrival), 'arrived');
  assert.equal(sim.boardingRequests(atStop, first, arrival).length, 2);
  const cancel = { type: 'cancel', id: firstId };
  const cancelled = apply(atStop, cancel);
  assert.equal(sim.requestStage(cancelled.requests[0], arrival), 'cancelled');
  assert.equal(cancelled.requests[0].cancelledAt, arrival);
  assert.deepEqual(sim.reachedAlerts(cancelled.requests[0], arrival), []);
  assert.deepEqual(sim.boardingRequests(cancelled, first, arrival).map(request => request.id), [secondId]);
  assert.equal(apply(cancelled, cancel), cancelled);

  const departed = apply(atStop, { type: 'advance', tripId: first.id });
  assert.ok(sim.transition(departed, cancel, initialTime).error);
});

test('the cutoff counts a request once, excludes late arrivals and preserves the decision after later cancellations', () => {
  let state = apply(paused(), { type: 'scenario', value: 'sparse' });
  state = apply(state, reserve());
  const before = sim.comparisonFor(state);
  assert.equal(before.summary.live, 1);
  assert.equal(before.summary.total, 1);
  assert.equal(state.requests[0].boardAt, 36 * sim.dispatch.minute);
  assert.equal(before.summary.buckets[0].from, 0);
  const legacy = { ...state, requests: state.requests.map(({ waitingAt, ...request }) => request) };
  assert.deepEqual(sim.comparisonFor(legacy).summary, before.summary);
  state = apply(state, { type: 'close-dispatch' });
  assert.equal(sim.elapsedAt(state, initialTime), sim.dispatchCutoff(state));
  state = apply(state, reserve(secondId, second));
  state = apply(state, { type: 'cancel', id: firstId });
  const after = sim.comparisonFor(state);
  assert.equal(after.summary.live, 1);
  assert.equal(after.summary.late, before.summary.late + 1);
  assert.deepEqual(after.withRequests, before.withRequests);
  assert.deepEqual(after.without, before.without);
});

test('a rider can declare a future wait and selects an arrival that follows it', () => {
  const initial = apply(paused(), { type: 'scenario', value: 'sparse' });
  const action = { ...reserve(firstId, second), channel: 'mobile', waitingOffset: 15 };
  const state = apply(initial, action);
  const [request] = state.requests;
  assert.equal(request.createdAt, 0);
  assert.equal(request.waitingAt, 15 * sim.dispatch.minute);
  assert.equal(request.boardAt, 63 * sim.dispatch.minute);
  assert.equal(sim.comparisonFor(state).summary.buckets[0].from, 15);
  assert.deepEqual(sim.boardingRequests(state, second, 0), []);
  assert.deepEqual(sim.boardingRequests(state, second, 11 * sim.dispatch.minute).map(item => item.id), [firstId]);
  assert.equal(sim.comparisonFor(apply(state, { type: 'cancel', id: firstId })).summary.cancelled, 1);
  assert.ok(sim.transition(initial, { ...action, channel: 'kiosk' }, initialTime).error);
});

test('a cancellation before cutoff is excluded and a new input window starts with its own records', () => {
  let state = apply(paused(), { type: 'scenario', value: 'sparse' });
  state = apply(state, reserve());
  state = apply(state, { type: 'cancel', id: firstId });
  assert.equal(sim.comparisonFor(state).summary.total, 0);
  assert.equal(sim.comparisonFor(state).summary.cancelled, 1);
  state = apply(state, { type: 'open-dispatch' });
  assert.equal(sim.comparisonFor(state).summary.cancelled, 0);
  assert.equal(state.requests.length, 1);
});

test('the same fleet and evaluation passengers are used and the models agree with no request inputs', () => {
  const demo = sim.compare('regular');
  assert.equal(demo.count, demo.sample.reduce((total, slot) => total + slot.counts[0] + slot.counts[1], 0));
  for (const key of Object.keys(sim.scenarios)) {
    const result = sim.compare(key);
    assert.equal(result.without.operating, result.withRequests.operating);
    assert.equal(result.rule.operating, result.withRequests.operating);
    assert.equal(result.fixed.operating, result.withRequests.operating);
    assert.equal(result.fixed.extra, sim.scenarios[key].vehicle ? sim.dispatch.fixedDeparture : null);
    for (const evaluation of [result.fixed, result.rule, result.without, result.withRequests]) {
      assert.equal(evaluation.boarded + evaluation.missing, result.count);
      if (sim.scenarios[key].vehicle) assert.ok(sim.dispatch.candidates.includes(evaluation.extra));
    }
  }
  const sparse = sim.compare('sparse');
  assert.equal(sparse.summary.total, 0);
  assert.deepEqual(sparse.without, sparse.withRequests);
  const unavailable = apply(apply(paused(), { type: 'scenario', value: 'unavailable' }), { type: 'close-dispatch' });
  assert.equal(sim.comparisonFor(unavailable).withRequests.extra, null);
  assert.ok(sim.transition(unavailable, { type: 'approve' }, initialTime).error);
});

test('changing request capture preserves the same passengers and changing surge timing moves the demand wave', () => {
  const standard = apply(paused(), { type: 'scenario', value: 'surge' });
  const low = apply(standard, { type: 'configure-dispatch', capture: 10 });
  const baseline = sim.comparisonFor(standard);
  const fewerSignals = sim.comparisonFor(low);
  assert.deepEqual(fewerSignals.people, baseline.people);
  assert.ok(fewerSignals.summary.fixture < baseline.summary.fixture);
  assert.ok(sim.transition(standard, { type: 'configure-dispatch', capture: 80 }, initialTime).error);
  const advanced = apply(low, { type: 'configure-dispatch', waveAt: 15 });
  assert.equal(advanced.dispatchWindow.capture, 10);
  assert.equal(advanced.dispatchWindow.waveAt, 15);
  assert.equal(advanced.dispatchWindow.seed, standard.dispatchWindow.seed);
  assert.notDeepEqual(sim.comparisonFor(advanced).people, baseline.people);
});

test('weekday and hour influence sampling and regenerating a sample changes its arrivals', () => {
  let state = paused();
  const firstSample = sim.comparisonFor(state).people;
  assert.deepEqual(sim.comparisonFor(state).people, firstSample);
  state = apply(state, { type: 'open-dispatch' });
  assert.notDeepEqual(sim.comparisonFor(state).people, firstSample);
  const quiet = sim.compare('regular', [], { id: 1, start: 0, weekday: 6, hour: 20, seed: sim.dispatch.defaultSample.seed });
  assert.ok(quiet.count < firstSample.length);
  assert.equal(quiet.proposal, null);
  const legacy = { ...state, dispatchWindow: { id: 1, start: 0 } };
  assert.equal(sim.restoreState(legacy).dispatchWindow.hour, sim.dispatch.defaultSample.hour);
});

test('a recommendation needs approval and runs one extra trip within its planned window', () => {
  const surge = apply(paused(), { type: 'scenario', value: 'surge' });
  const { id: windowId } = surge.dispatchWindow;
  const approve = { type: 'approve', windowId };
  const next = { type: 'next-dispatch-event', windowId };
  assert.ok(sim.transition(surge, approve, initialTime).error);
  const review = apply(surge, { type: 'close-dispatch', windowId });
  assert.equal(review.dispatchRun.decision, 'pending');
  assert.equal(sim.approvedDeparture(review), null);
  assert.ok(sim.transition(review, next, initialTime).error);
  const declined = apply(review, { type: 'decline-dispatch', windowId });
  assert.equal(declined.dispatchRun.decision, 'base');
  assert.equal(sim.approvedDeparture(declined), null);
  assert.ok(sim.transition(declined, approve, initialTime).error);
  assert.ok(sim.transition(apply(review, { type: 'open-dispatch' }), approve, initialTime).error);

  let running = apply(review, approve);
  assert.equal(apply(running, approve), running);
  const { extra, end } = running.dispatchRun.offer;
  assert.equal(sim.approvedDeparture(running), extra);
  assert.equal(end - extra, sim.dispatch.operatingMinutes);
  const events = [];
  while (running.dispatchRun.at < sim.dispatch.horizon) {
    running = apply(running, next);
    events.push(running.dispatchRun.at);
  }
  assert.ok(events.includes(extra) && events.includes(end));
  const { people, baseline } = sim.comparisonFor(running);
  const applied = sim.dispatch.evaluate(people, sim.approvedDeparture(running), running.dispatchRun.at);
  assert.equal(applied.operating - baseline.operating, sim.dispatch.operatingMinutes);
  assert.ok(applied.boarded > baseline.boarded);
});

test('approach notifications still fire at the previous two stops of the selected bus', () => {
  let state = apply(paused(), reserve());
  for (const expected of [0, 1, 2]) {
    state = apply(state, { type: 'advance', tripId: first.id });
    assert.equal(sim.reachedAlerts(state.requests[0], sim.elapsedAt(state, initialTime)).length, expected);
  }
  assert.equal(sim.boardingRequests(state, second, sim.elapsedAt(state, initialTime)).length, 0);
});
