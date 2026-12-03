(function (root) {
  'use strict';

  const dispatch = typeof module !== 'undefined' ? require('./dispatch.js') : root.BusDispatch;
  const stopInterval = 9000;
  const dwellTime = 1400;
  const retryWait = 5000;
  const stopId = 'demo-a';
  const stops = [
    { name: '기점·종점', label: '기점·종점' },
    { name: '도심 입구', label: '도심 입구' },
    { name: '전전 정류장', label: '전전 정류장' },
    { name: '직전 정류장', label: '직전 정류장' },
    { name: dispatch.stopNames[0], label: dispatch.stopNames[0], boarding: true },
    { name: '회차 정류장', label: '회차 정류장' },
  ];
  const boardingIndex = stops.findIndex(stop => stop.boarding);
  const loopTime = stops.length * stopInterval;
  const trips = [
    { id: 'demo-1', title: '시연 A · 1호차', number: '1호차', offset: 0 },
    { id: 'demo-2', title: '시연 A · 2호차', number: '2호차', offset: loopTime / 2 },
  ];
  const alarmEvents = [
    { before: 2 * stopInterval, title: '전전 정류장 도착', detail: '주변을 이용 중이라면 복귀를 준비하세요.' },
    { before: stopInterval, title: '직전 정류장 도착', detail: '탑승 정류장으로 돌아가세요.' },
    { before: 0, title: '버스가 도착했습니다', detail: '정류장에서 차량 번호를 확인하세요.' },
  ];
  const destinations = ['도심 광장', '환승센터'];
  const waitingOffsets = [0, 5, 15, 30, 45, 60];
  const { scenarios, compare, timeLabel } = dispatch;

  function initialState(session = 1, now = Date.now()) {
    return {
      session, clock: { elapsed: 0, startedAt: now }, scenario: 'regular',
      dispatchWindow: { id: 1, start: 0, ...dispatch.defaultSample }, dispatchRun: null, requests: [],
    };
  }

  function elapsedAt(state, now = Date.now()) {
    return state.clock.elapsed + (state.clock.startedAt === null ? 0 : Math.max(0, now - state.clock.startedAt));
  }

  function vehicleAt(trip, elapsed) {
    const routeTime = elapsed + trip.offset;
    const passedStops = Math.floor(routeTime / stopInterval);
    const index = passedStops % stops.length;
    const within = routeTime % stopInterval;
    const progress = Math.max(0, (within - dwellTime) / (stopInterval - dwellTime));
    return {
      index,
      next: (index + 1) % stops.length,
      lap: Math.floor(routeTime / loopTime) + 1,
      progress: (passedStops + progress) / stops.length,
      atStop: within < dwellTime,
    };
  }

  function nextBoarding(trip, elapsed, waitingAt = elapsed) {
    const routeTime = elapsed + trip.offset;
    const earliest = Math.max(routeTime + 1, waitingAt + trip.offset);
    const lap = Math.floor(earliest / loopTime);
    const arrival = lap * loopTime + boardingIndex * stopInterval;
    return (arrival >= earliest ? arrival : arrival + loopTime) - trip.offset;
  }

  function requestStage(request, elapsed) {
    if (request.cancelled) return 'cancelled';
    if (elapsed < request.boardAt) return 'waiting';
    if (elapsed < request.boardAt + dwellTime) return 'arrived';
    return 'departed';
  }

  function deliveryState(request, elapsed, now = Date.now()) {
    const phase = requestStage(request, elapsed);
    if (phase !== 'waiting') return phase;
    if (request.acknowledgedAt !== null) return 'received';
    return now - request.sentAt >= retryWait ? 'unconfirmed' : 'pending';
  }

  function dispatchCutoff(state) {
    return state.dispatchWindow.start + dispatch.cutoff * dispatch.minute;
  }

  function comparisonFor(state) {
    return compare(state.scenario, state.requests, state.dispatchWindow);
  }

  function approvedDeparture(state) {
    return state.dispatchRun?.decision === 'approved' ? state.dispatchRun.offer.extra : null;
  }

  function boardingRequests(state, trip, elapsed) {
    const vehicle = vehicleAt(trip, elapsed);
    const boardAt = vehicle.atStop && vehicle.index === boardingIndex
      ? elapsed - (elapsed + trip.offset) % stopInterval
      : nextBoarding(trip, elapsed);
    return state.requests.filter(request => request.tripId === trip.id && request.boardAt === boardAt && !request.cancelled);
  }

  function reachedAlerts(request, elapsed) {
    if (!request || request.cancelled) return [];
    return alarmEvents.filter(event => {
      const at = request.boardAt - event.before;
      return at > request.createdAt && at <= elapsed;
    });
  }

  function validId(id) {
    return typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
  }

  function validRequest(action) {
    return validId(action.id)
      && trips.some(trip => trip.id === action.tripId)
      && destinations.includes(action.destination)
      && ['mobile', 'kiosk'].includes(action.channel)
      && (action.channel === 'mobile'
        ? waitingOffsets.includes(action.waitingOffset ?? 0)
        : (action.waitingOffset ?? 0) === 0);
  }

  function restoreState(saved, now = Date.now()) {
    const clock = saved?.clock;
    const window = saved?.dispatchWindow;
    if (Number.isFinite(clock?.elapsed) && clock.elapsed >= 0
      && (clock.startedAt === null || Number.isFinite(clock.startedAt))
      && Number.isInteger(window?.id) && Number.isFinite(window.start)
      && Array.isArray(saved.requests) && Object.hasOwn(scenarios, saved.scenario)) {
      if (dispatch.validSample(window) && Object.hasOwn(saved, 'dispatchRun')) return saved;
      const sample = { ...dispatch.defaultSample, ...window };
      return {
        ...saved,
        dispatchWindow: dispatch.validSample(sample) ? sample : { ...window, ...dispatch.defaultSample },
        dispatchRun: null,
      };
    }
    return initialState((saved?.session ?? 0) + 1, now);
  }

  function openWindow(state, elapsed, sample) {
    return { ...sample, id: state.dispatchWindow.id + 1, start: elapsed };
  }

  function transition(state, action, now = Date.now()) {
    if (!action || typeof action.type !== 'string') return { error: '시연 동작을 확인해 주세요.' };
    const elapsed = elapsedAt(state, now);
    switch (action.type) {
      case 'reset':
        return { state: initialState(state.session + 1, now) };
      case 'set-running':
        if (typeof action.running !== 'boolean') return { error: '운행 상태를 확인해 주세요.' };
        if ((state.clock.startedAt !== null) === action.running) return { state };
        return { state: { ...state, clock: { elapsed, startedAt: action.running ? now : null } } };
      case 'advance': {
        const trip = trips.find(item => item.id === action.tripId);
        if (!trip) return { error: '차량 번호를 확인해 주세요.' };
        const atNextStop = elapsed + stopInterval - (elapsed + trip.offset) % stopInterval;
        return { state: { ...state, clock: { elapsed: atNextStop, startedAt: state.clock.startedAt === null ? null : now } } };
      }
      case 'reserve': {
        const { id, tripId, destination, channel } = action;
        if (!validRequest(action)) return { error: '승차 요청 정보를 확인해 주세요.' };
        if (state.requests.some(request => request.id === id)) return { state };
        const trip = trips.find(item => item.id === tripId);
        const requests = state.requests.length < 300 ? state.requests : state.requests.filter(request =>
          request.windowId === state.dispatchWindow.id || (!request.cancelled && request.boardAt + dwellTime > elapsed));
        if (requests.length >= 300) return { error: '시연 요청 한도에 도달했습니다. 시뮬레이션을 초기화해 주세요.' };
        const waitingAt = elapsed + (action.waitingOffset ?? 0) * dispatch.minute;
        const request = {
          id, tripId, destination, channel, windowId: state.dispatchWindow.id,
          createdAt: elapsed, waitingAt, boardAt: nextBoarding(trip, elapsed, waitingAt),
          sentAt: now, attempts: 1, acknowledgedAt: null, cancelled: false, cancelledAt: null,
        };
        return { state: { ...state, requests: [...requests, request] } };
      }
      case 'retry': {
        const request = state.requests.find(item => item.id === action.id);
        if (!request || requestStage(request, elapsed) !== 'waiting') return { error: '이 요청의 전달 시간이 끝났습니다.' };
        if (deliveryState(request, elapsed, now) !== 'unconfirmed') return { state };
        return { state: { ...state, requests: state.requests.map(item =>
          item === request ? { ...item, sentAt: now, attempts: item.attempts + 1 } : item) } };
      }
      case 'driver-receive': {
        const trip = trips.find(item => item.id === action.tripId);
        if (!trip || !Array.isArray(action.ids) || action.ids.length > 300 || !action.ids.every(validId)) {
          return { error: '단말의 차량과 요청을 확인해 주세요.' };
        }
        const ids = new Set(action.ids);
        const active = new Set(boardingRequests(state, trip, elapsed).filter(request => ids.has(request.id) && request.acknowledgedAt === null));
        if (!active.size) return { state };
        return { state: { ...state, requests: state.requests.map(item =>
          active.has(item) ? { ...item, acknowledgedAt: now } : item) } };
      }
      case 'cancel': {
        const request = state.requests.find(item => item.id === action.id);
        if (!request || request.cancelled) return { state };
        if (requestStage(request, elapsed) === 'departed') return { error: '이미 차량이 출발해 이번 탑승 안내가 끝났습니다.' };
        return { state: { ...state, requests: state.requests.map(item =>
          item === request ? { ...item, cancelled: true, cancelledAt: elapsed } : item) } };
      }
      case 'scenario':
      case 'configure-dispatch':
      case 'open-dispatch': {
        const window = state.dispatchWindow;
        const scenario = action.type === 'scenario' ? action.value : action.scenario ?? state.scenario;
        const seed = action.type === 'open-dispatch' ? (window.seed + 0x9e3779b9) >>> 0 : window.seed;
        const sample = {
          weekday: action.weekday ?? window.weekday,
          hour: action.hour ?? window.hour,
          waveAt: action.waveAt ?? window.waveAt,
          capture: action.capture ?? window.capture,
          seed,
        };
        if (!Object.hasOwn(scenarios, scenario) || !dispatch.validSample(sample)) return { error: '요일과 시간대, 수요 조건을 확인해 주세요.' };
        if (action.type !== 'open-dispatch' && scenario === state.scenario
          && Object.keys(sample).every(key => sample[key] === window[key])) return { state };
        return { state: {
          ...state, scenario, clock: { elapsed, startedAt: null }, dispatchWindow: openWindow(state, elapsed, sample), dispatchRun: null,
        } };
      }
      case 'close-dispatch': {
        if (action.windowId !== undefined && action.windowId !== state.dispatchWindow.id) return { error: '현재 실험에서 배차 판단을 시작해 주세요.' };
        if (state.dispatchRun) return { state };
        const { proposal } = comparisonFor(state);
        return { state: {
          ...state, clock: { elapsed: Math.max(elapsed, dispatchCutoff(state)), startedAt: null },
          dispatchRun: { offer: proposal, decision: proposal ? 'pending' : 'base', at: dispatch.cutoff },
        } };
      }
      case 'approve':
      case 'decline-dispatch': {
        const run = state.dispatchRun;
        const decision = action.type === 'approve' ? 'approved' : 'base';
        if (action.windowId !== state.dispatchWindow.id || !run?.offer) return { error: '현재 실험의 AI 제안을 확인해 주세요.' };
        if (run.decision === decision) return { state };
        if (run.decision !== 'pending') return { error: '이 제안은 이미 처리됐습니다.' };
        return { state: { ...state, dispatchRun: { ...run, decision } } };
      }
      case 'next-dispatch-event': {
        const run = state.dispatchRun;
        if (action.windowId !== state.dispatchWindow.id || !run || run.decision === 'pending') {
          return { error: '현재 실험의 배차 결정을 확인해 주세요.' };
        }
        const at = dispatch.nextServiceMinute(approvedDeparture(state), run.at);
        return at === run.at ? { state } : { state: { ...state, dispatchRun: { ...run, at } } };
      }
      default:
        return { error: '지원하는 시연 동작을 선택해 주세요.' };
    }
  }

  const api = {
    trips, stops, stopId, destinations, scenarios, waitingOffsets, stopInterval, loopTime, retryWait, initialState, restoreState, elapsedAt, transition,
    vehicleAt, nextBoarding, requestStage, deliveryState, boardingRequests, reachedAlerts, compare, comparisonFor,
    dispatchCutoff, approvedDeparture, timeLabel, dispatch,
  };
  if (typeof module !== 'undefined') module.exports = api;
  else root.BusSimulation = api;
}(globalThis));

