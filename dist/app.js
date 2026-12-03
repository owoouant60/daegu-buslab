(function () {
  'use strict';

  const sim = globalThis.BusSimulation;
  const byId = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const urlMode = params.get('mode');
  const selectedMode = urlMode === 'dashboard' && location.hash === '#dispatch' ? 'effects' : urlMode;
  const mode = ['dashboard', 'effects', 'kiosk', 'mobile', 'driver'].includes(selectedMode) ? selectedMode : 'intro';
  const integrated = mode === 'dashboard';
  const effectsMode = mode === 'effects';
  const driverMode = mode === 'driver';
  const guided = integrated && params.get('demo') === '1';
  const storageKey = 'daegu-buslab-v2';
  const phoneKey = 'daegu-buslab-request-v2';
  const { stopId, dispatch } = sim;
  const views = [];
  const vehicles = [];
  const stopNodes = [];
  const seenNotifications = new Set();
  const statusLabels = {
    waiting: '시스템 접수', arrived: '정류장 도착', departed: '이번 탑승 안내 종료', cancelled: '요청 취소됨',
  };
  const deliveryLabels = {
    pending: '기사 단말 수신 대기',
    unconfirmed: '기사 단말 수신 미확인',
    received: '기사 단말 수신 확인',
  };
  let riderRequestId = guided ? null : validId(params.get('r')) || getStored(phoneKey);
  let selectedDestination = null;
  let waitingOffset = 0;
  let selectedTrip = sim.trips[0];
  let phoneScanned = mode === 'mobile' && params.get('stop') === stopId;
  let state = guided ? storyState() : readLocal();
  let lanOrigin = '';
  let shared = false;
  let networkVersion = 0;
  let clockOffset = 0;
  let pending = false;
  let polling = false;
  let pendingReservation;
  let connectionReady = Promise.resolve(false);
  let serverChecked = false;
  const terminalTrip = sim.trips.find(trip => trip.id === params.get('vehicle')) ?? sim.trips[0];
  let terminalPaused = false;
  let lastSync = 0;
  let lastReceiptAttempt = 0;
  let toastTimer;
  let selectedShop = '';
  let notificationView;
  let notificationsInitialized = false;
  let registration;
  let comparisonState;
  let reducedMotion;
  let track;
  let driverScene;
  let storyTimer;
  let storyPlaying = false;
  let storyNote = '';

  function getStored(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function setStored(key, value) {
    if (guided) return;
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch { /* The current page can still use its in-memory state. */ }
  }

  function readLocal(fallback) {
    let saved;
    try { saved = JSON.parse(getStored(storageKey)); } catch { /* Recover a missing or invalid demo save. */ }
    const recovered = saved ? sim.restoreState(saved) : fallback ?? sim.initialState();
    if (recovered !== saved && mode !== 'intro') setStored(storageKey, JSON.stringify(recovered));
    return recovered;
  }

  function validId(value) {
    return typeof value === 'string' && /^[a-f0-9]{24}$/.test(value) ? value : null;
  }

  function newId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function requestForUser() {
    return state.requests.find(item => item.id === riderRequestId);
  }

  function currentElapsed() {
    return sim.elapsedAt(state, Date.now() + clockOffset);
  }

  function chooseBookedTrip() {
    const request = requestForUser();
    if (!request || !['waiting', 'arrived'].includes(sim.requestStage(request, currentElapsed()))) return;
    selectedTrip = sim.trips.find(trip => trip.id === request.tripId) ?? selectedTrip;
  }

  function showMessage(message) {
    clearTimeout(toastTimer);
    byId('message').textContent = message;
    byId('message').hidden = false;
    toastTimer = setTimeout(() => { byId('message').hidden = true; }, 4200);
  }

  function acceptShared(result, clientStart) {
    if (!result.state?.clock || !result.state.dispatchWindow || !Number.isFinite(result.version)) return false;
    const firstConnection = !shared;
    if (!firstConnection && result.state.session === state.session && result.version < networkVersion) return true;
    const updated = firstConnection || result.state.session !== state.session || result.version !== networkVersion;
    networkVersion = result.version;
    clockOffset = Number.isFinite(result.now) ? Math.round(result.now - (clientStart + Date.now()) / 2) : 0;
    lastSync = Date.now();
    shared = true;
    lanOrigin = result.origin || '';
    if (updated) state = result.state;
    if (integrated && firstConnection) chooseBookedTrip();
    if (updated) render();
    return true;
  }

  async function connectShared(initial = false) {
    if (guided || terminalPaused || polling || (!initial && pending) || !['http:', 'https:'].includes(location.protocol)) return false;
    polling = true;
    const clientStart = Date.now();
    try {
      const response = await fetch('./api/demo', { cache: 'no-store', signal: AbortSignal.timeout(2500) });
      if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) return false;
      const result = await response.json();
      return !terminalPaused && (initial || !pending) && acceptShared(result, clientStart);
    } catch {
      return false;
    } finally {
      polling = false;
    }
  }

  async function perform(action, quiet = false) {
    if (pending) return false;
    pending = true;
    try {
      await connectionReady;
      if (!shared) {
        if (!guided) state = readLocal(state);
        const result = sim.transition(state, action);
        if (result.error) {
          if (!quiet) showMessage(result.error);
          return false;
        }
        state = result.state;
        setStored(storageKey, JSON.stringify(state));
        render();
        return true;
      }
      const clientStart = Date.now();
      const response = await fetch('./api/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action),
        signal: AbortSignal.timeout(3000),
      });
      const result = await response.json();
      if (!response.ok || result.error) {
        if (!quiet) showMessage(result.error || '시연 서버 연결을 확인해 주세요.');
        return false;
      }
      return acceptShared(result, clientStart);
    } catch {
      if (!quiet) showMessage('시연 서버 연결을 확인해 주세요.');
      return false;
    } finally {
      pending = false;
    }
  }

  function phoneUrl(request) {
    let url = new URL(location.href);
    if (shared && lanOrigin && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      url = new URL(url.pathname, lanOrigin);
    }
    url.search = '';
    url.hash = '';
    url.searchParams.set('mode', 'mobile');
    url.searchParams.set('stop', stopId);
    if (request) {
      url.searchParams.set('r', request.id);
      if (!shared) {
        url.searchParams.set('t', String(sim.trips.findIndex(trip => trip.id === request.tripId)));
        url.searchParams.set('d', String(sim.destinations.indexOf(request.destination)));
        url.searchParams.set('b', (request.boardAt / sim.stopInterval).toString(36));
        url.searchParams.set('c', Math.floor(request.createdAt / 1000).toString(36));
      }
    }
    return url;
  }

  function drawLink(canvasId, linkId, guidanceId, request) {
    const url = phoneUrl(request);
    const canvas = byId(canvasId);
    byId(linkId).href = url.href;
    const canScan = url.protocol === 'https:' || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
    canvas.hidden = !canScan;
    if (!canScan) {
      setText(byId(guidanceId), '휴대폰에서 스캔하려면 같은 Wi-Fi에서 시연 서버를 실행하세요.');
      return;
    }
    try {
      if (canvas.dataset.url !== url.href) {
        globalThis.StationQR.draw(canvas, url.href);
        canvas.dataset.url = url.href;
      }
      setText(byId(guidanceId), shared ? '같은 Wi-Fi의 휴대폰에서 스캔하면 이 시뮬레이션과 연결됩니다.' : '스캔하면 휴대폰에서 승차 시연을 열 수 있습니다.');
    } catch {
      canvas.hidden = true;
      setText(byId(guidanceId), '아래 링크에서 휴대폰 화면을 열 수 있습니다.');
    }
  }

  function roundTrack(width, height) {
    const left = Math.max(34, width * .10);
    const right = width - left;
    const top = 35;
    const bottom = height - 35;
    const middle = width / 2;
    const radius = Math.min(24, (right - left) / 4, (bottom - top) / 4);
    const curveLength = radius * Math.PI / 2;
    const straight = (x1, y1, x2, y2) => ({
      length: Math.hypot(x2 - x1, y2 - y1),
      place: amount => ({ x: x1 + (x2 - x1) * amount, y: y1 + (y2 - y1) * amount, bend: 0 }),
    });
    const curve = (x, y, starts) => ({
      length: curveLength,
      place: amount => ({
        x: x + radius * Math.cos(starts + amount * Math.PI / 2),
        y: y + radius * Math.sin(starts + amount * Math.PI / 2),
        bend: Math.sin(amount * Math.PI),
      }),
    });
    const parts = [
      straight(middle, top, right - radius, top),
      curve(right - radius, top + radius, -Math.PI / 2),
      straight(right, top + radius, right, bottom - radius),
      curve(right - radius, bottom - radius, 0),
      straight(right - radius, bottom, left + radius, bottom),
      curve(left + radius, bottom - radius, Math.PI / 2),
      straight(left, bottom - radius, left, top + radius),
      curve(left + radius, top + radius, Math.PI),
      straight(left + radius, top, middle, top),
    ];
    const perimeter = parts.reduce((sum, part) => sum + part.length, 0);
    function at(progress) {
      let distance = progress % 1 * perimeter;
      for (const part of parts) {
        if (distance < part.length) return part.place(distance / part.length);
        distance -= part.length;
      }
      return parts[0].place(0);
    }
    return { left, top, right, bottom, radius, at };
  }

  function placeOnLoop(node, point) {
    node.style.left = point.x + 'px';
    node.style.top = point.y + 'px';
  }

  function resizeTrack() {
    const map = byId('loop-map');
    if (map.clientWidth < 150 || map.clientHeight < 100) return;
    track = roundTrack(map.clientWidth, map.clientHeight);
    const road = map.querySelector('.loop-road');
    Object.assign(road.style, {
      left: track.left + 'px',
      top: track.top + 'px',
      width: track.right - track.left + 'px',
      height: track.bottom - track.top + 'px',
      borderRadius: track.radius + 'px',
    });
    for (const [index, node] of stopNodes.entries()) {
      const point = track.at(index / sim.stops.length);
      node.classList.toggle('label-below', point.y > map.clientHeight / 2);
      placeOnLoop(node, point);
    }
    paintMotion(currentElapsed());
  }

  function positionLabel(vehicle) {
    if (vehicle.atStop) return sim.stops[vehicle.index].label + ' 정차';
    return sim.stops[vehicle.next].label + ' 방면';
  }

  function paintMotion(elapsed) {
    if (!track) return;
    const reduce = reducedMotion.matches;
    for (const { trip, marker } of vehicles) {
      const vehicle = sim.vehicleAt(trip, elapsed);
      const progress = reduce ? vehicle.lap - 1 + vehicle.index / sim.stops.length : vehicle.progress;
      const point = track.at(progress);
      placeOnLoop(marker, point);
      if (trip === selectedTrip) {
        const trafficTime = reduce ? Math.floor(elapsed / sim.stopInterval) * sim.stopInterval : elapsed;
        driverScene.draw(progress, trafficTime, point.bend);
      }
    }
  }

  function renderDriverAndRoute(elapsed) {
    for (const { trip, button, label, terminal, terminalStatus } of vehicles) {
      const vehicle = sim.vehicleAt(trip, elapsed);
      const hasRequest = sim.boardingRequests(state, trip, elapsed).length > 0;
      const status = hasRequest ? '승차 요청 있음' : '승차 요청 없음';
      button.setAttribute('aria-pressed', String(trip === selectedTrip));
      setText(label, positionLabel(vehicle));
      terminal.classList.toggle('has-request', hasRequest);
      setText(terminalStatus, status);
      if (trip === selectedTrip) {
        setText(byId('driver-trip'), trip.title);
        setText(byId('board-status'), status);
        byId('driver-notice').classList.toggle('has-request', hasRequest);
      }
    }
    const running = state.clock.startedAt !== null;
    setText(byId('toggle-run'), running ? '일시정지' : '주행 재개');
    setText(byId('run-state'), running ? '두 대 순환 중' : '주행 일시정지');
    byId('run-state').classList.toggle('paused', !running);
  }

  function renderComparison(elapsed) {
    const scenario = sim.scenarios[state.scenario];
    const { weekday, hour, waveAt, capture } = state.dispatchWindow;
    const showTime = value => dispatch.timeLabel(value, hour);
    const closed = elapsed >= sim.dispatchCutoff(state);
    const elapsedMinutes = Math.floor((elapsed - state.dispatchWindow.start) / dispatch.minute);
    setText(byId('input-clock'), showTime(Math.min(dispatch.cutoff, elapsedMinutes)) + (closed ? ' · 마감' : ''));
    setText(byId('input-deadline'), showTime(dispatch.cutoff));
    byId('close-input').disabled = state.dispatchRun !== null;
    if (comparisonState === state) return;
    comparisonState = state;
    const comparison = sim.comparisonFor(state);
    const { summary, fixed, rule, without, withRequests } = comparison;
    byId('dispatch-weekday').value = String(weekday);
    byId('dispatch-hour').value = String(hour);
    byId('scenario').value = state.scenario;
    byId('wave-start').value = String(waveAt);
    byId('wave-start').disabled = !scenario.wave;
    byId('request-capture').value = String(capture);
    byId('request-capture').disabled = Boolean(scenario.silent);
    setText(byId('scenario-description'), scenario.description);
    setText(byId('demand-reference'), '가상 승객 ' + comparison.count + '명 · 대구 시간대 비중 ' +
      (comparison.hourShare * 100).toFixed(1) + '% · 평일 평균 대비 요일 수요 ' + Math.round(comparison.weekdayFactor * 100) + '%');
    const largestSlot = Math.max(1, ...comparison.sample.map(slot => slot.counts[0] + slot.counts[1]));
    byId('demand-sample').replaceChildren(...comparison.sample.map(({ from, counts }) => {
      const item = element('li');
      const bar = element('span', undefined, 'demand-bar');
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', '정류장 A ' + counts[0] + '명, 정류장 B ' + counts[1] + '명');
      for (const count of counts) {
        const part = element('i');
        part.style.width = count / largestSlot * 100 + '%';
        bar.append(part);
      }
      item.append(element('span', showTime(from) + '–' + showTime(from + dispatch.interval)), bar, element('strong', (counts[0] + counts[1]) + '명'));
      return item;
    }));
    setText(byId('input-counts'), '반영 ' + summary.total + '건 · 재생용 ' + summary.fixture + '건 · 지금 웹에서 ' + summary.live +
      '건 · 마감 뒤 제외 ' + summary.late + '건 · 취소 제외 ' + summary.cancelled + '건');
    byId('input-buckets').replaceChildren(...(summary.buckets.length ? summary.buckets.map(bucket => {
      const label = bucket.stop + ' · ' + dispatch.direction + ' · ' +
        showTime(bucket.from) + '–' + showTime(bucket.from + dispatch.interval);
      const item = element('li');
      item.append(element('span', label), element('strong', bucket.count + '건'));
      return item;
    }) : [element('li', '마감 전에 반영할 요청이 없습니다. 요일·시간대 기본값으로 계산합니다.')]));
    const spareCount = scenario.vehicle ? 1 : 0;
    setText(byId('compare-resources'), '가상 승객 ' + comparison.count + '명 · 예비차 ' + spareCount + '회 · 총 차량 운행 ' +
      withRequests.operating + '분씩');
    setText(byId('compare-candidates'), scenario.vehicle
      ? '공통 출발 후보 ' + dispatch.candidates.map(showTime).join(' · ') + ' / 고정 증차 ' + showTime(dispatch.fixedDeparture)
      : '가용 예비차가 없어 네 방식 모두 기본 배차로 계산합니다.');
    setText(byId('compare-metric-note'), 'P90은 탑승자 10명 중 약 9명이 이 시간 안에 탔음을 뜻합니다. 미탑승은 ' +
      showTime(dispatch.horizon) + '까지 못 탄 인원입니다.');
    const rows = [
      ['고정 증차', fixed],
      ['단순 규칙 · 요청 사용', rule],
      ['AI · 요청 미사용', without],
      ['AI · 요청 사용', withRequests],
    ];
    const waitScale = Math.max(30, ...rows.map(([, result]) => result.p90 ?? 0));
    byId('results-chart').replaceChildren(...rows.map(([label, result]) => {
      const wait = result.p90 === null ? '—' : result.p90 + '분';
      const line = element('div', undefined, 'result-line');
      const caption = element('div');
      caption.append(element('strong', label), element('small', result.extra === null
        ? '기본 운행만' : '예비차 ' + showTime(result.extra) + ' 출발'));
      const waitBar = element('div', undefined, 'wait-stat');
      const fill = element('span', undefined, 'wait-fill');
      fill.style.width = (result.p90 ?? 0) / waitScale * 100 + '%';
      fill.setAttribute('aria-hidden', 'true');
      waitBar.append(fill, element('span', '탑승자 대기 P90 ', 'sr-only'), element('strong', wait));
      const missing = element('span', undefined, 'missing-stat');
      missing.append(element('span', '미탑승 ', 'sr-only'), element('strong', result.missing + '명'));
      line.append(caption, waitBar, missing);
      return line;
    }));
    const requestResult = !summary.total
      ? '마감 전 요청 0건으로 두 AI에 같은 수요를 입력했습니다.'
      : 'AI의 출발 선택은 요청 미사용 ' + showTime(without.extra) + ' · 사용 ' + showTime(withRequests.extra) + '입니다.';
    const relativeToRule = dispatch.rankOutcomes(withRequests, rule);
    const ruleResult = relativeToRule === 0 ? '단순 규칙과 AI의 미탑승·대기 P90이 같습니다.'
      : (relativeToRule < 0 ? '요청 사용 AI' : '단순 규칙') + '가 이 표본에서 앞섰습니다.';
    setText(byId('compare-finding'), scenario.vehicle ? requestResult + ' ' + ruleResult : '');
    renderDispatchReview(comparison, hour);
  }

  function renderDispatchReview(comparison, hour) {
    const run = state.dispatchRun;
    const pending = run?.decision === 'pending';
    const showTime = value => dispatch.timeLabel(value, hour);
    byId('dispatch-offer').hidden = !pending;
    byId('operation-panel').hidden = !run || pending;
    if (!run) {
      setText(byId('plan-confirmation'), 'AI 배차 판단을 누르면 예상 대기와 차량 수용량을 점검합니다.');
      return;
    }
    const offer = run.offer;
    if (pending) {
      setText(byId('plan-confirmation'), 'AI 제안 · 관리자 결정 대기');
      setText(byId('dispatch-offer-window'), showTime(offer.extra) + '–' + showTime(offer.end) + ' · 예비차 1회');
      const surge = offer.surge
        ? showTime(offer.from) + '–' + showTime(offer.from + dispatch.interval) + ' 예상 ' + offer.predicted + '명 · 평소 ' + offer.usual + '명. '
        : '';
      const capacity = offer.capacityRisk && offer.overflow
        ? '기본 배차에서 만차 대기 최대 약 ' + offer.overflow + '명 예측. '
        : '';
      setText(byId('dispatch-reason'), surge + capacity + '예상 대기 P90 기본 ' + offer.baseWait + '분 · 증차 ' + offer.extraWait + '분.');
      return;
    }
    const extra = sim.approvedDeparture(state);
    const ended = run.at === dispatch.horizon;
    const status = extra !== null ? '관리자 승인 · 한시 증차'
      : offer ? '관리자 결정 · 기본 배차 유지'
        : sim.scenarios[state.scenario].vehicle ? '기본 배차 · 증차 기준 미충족' : '기본 배차 · 가용 예비차 없음';
    setText(byId('plan-confirmation'), status);
    const result = dispatch.evaluate(comparison.people, extra, run.at);
    setText(byId('operation-clock'), showTime(run.at));
    setText(byId('operation-boarded'), result.boarded + '명');
    setText(byId('operation-waiting'), result.waiting + '명');
    setText(byId('base-departures'), '기본 출발 ' + dispatch.departures.map(showTime).join(' · ') + ' · 차량당 수용 ' + dispatch.seats + '명');
    const extraCard = byId('operation-extra');
    extraCard.hidden = extra === null;
    if (extra !== null) {
      const active = run.at >= extra && run.at < offer.end;
      extraCard.classList.toggle('in-service', active);
      setText(byId('operation-window'), showTime(extra) + '–' + showTime(offer.end) + ' · 예비차 1회');
      setText(byId('operation-status'), run.at < extra ? '예비차 투입 예정' : active ? '예비차 운행 중' : '예비차 운행 종료 · 기본 배차 복귀');
    }
    const wait = result.p90 === null ? '—' : result.p90 + '분';
    const outcome = extra === null ? '미탑승 ' + result.missing + '명 · 탑승자 대기 P90 ' + wait
      : '기본 배차 대비 미탑승 ' + comparison.baseline.missing + '명 → ' + result.missing + '명 · 적용 배차 대기 P90 ' + wait +
        ' · 차량 운행 +' + dispatch.operatingMinutes + '분';
    setText(byId('operation-result'), ended ? '운행 종료 · ' + outcome : '');
    byId('next-run-event').disabled = ended;
  }

  function showPassengerDevice(channel) {
    byId('sim-kiosk').hidden = channel !== 'kiosk';
    byId('sim-phone').hidden = channel !== 'mobile';
    for (const button of document.querySelectorAll('[data-device-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.deviceMode === channel));
    }
  }

  function renderDemoFlow(request, phase, elapsed) {
    const alertCount = sim.reachedAlerts(request, elapsed).length;
    const badge = byId('phone-alert-count');
    badge.hidden = alertCount === 0;
    if (alertCount) setText(badge, String(alertCount));
    const usingPhone = !byId('sim-phone').hidden;
    byId('qr-step').hidden = !usingPhone;
    let step = 'request';
    let prompt = '탑승객 화면에서 목적지와 차량을 고르고 승차 요청을 보내 보세요.';
    if (usingPhone && !phoneScanned) {
      step = 'scan';
      prompt = '휴대폰에서 정류장 QR을 스캔해 보세요.';
    } else if (phase === 'cancelled') {
      step = 'driver';
      prompt = '승차 취소가 해당 기사 단말의 요청 상태에 반영됩니다.';
    } else if (request) {
      const trip = sim.trips.find(item => item.id === request.tripId);
      const other = sim.trips.find(item => item.id !== request.tripId);
      if (alertCount) {
        step = 'alert';
        prompt = phase === 'waiting'
          ? '휴대폰에서 ' + trip.number + '의 도착 알림을 확인하세요.'
          : trip.number + '가 탑승 정류장에 도착했습니다. 휴대폰에서 마지막 알림을 확인하세요.';
      } else {
        step = 'driver';
        prompt = selectedTrip === trip
          ? trip.number + ' 기사 화면에 요청이 표시됩니다. ' + other.number + ' 단말도 확인해 보세요.'
          : trip.number + '로 돌아가 ‘다음 정류장’을 눌러 휴대폰 알림을 확인하세요.';
      }
    }
    for (const item of byId('demo-steps').children) {
      if (item.dataset.demoStep === step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    }
    setText(byId('demo-prompt'), storyNote || prompt);
  }

  function setDevice(view, request, phase, elapsed) {
    const needsScan = view.channel === 'mobile' && !phoneScanned;
    view.scanner.hidden = !needsScan;
    view.journey.hidden = needsScan;
    if (needsScan) return;
    view.choice.hidden = Boolean(request);
    view.request.hidden = !request;
    if (!request) {
      for (const button of view.destinationButtons) {
        button.setAttribute('aria-pressed', String(button.dataset.destination === selectedDestination));
      }
      view.routeGuide.hidden = !selectedDestination;
      view.departures.hidden = !selectedDestination;
      view.waitingField.hidden = view.channel !== 'mobile' || !selectedDestination;
      view.waitingSelect.value = String(waitingOffset);
      if (selectedDestination) setText(view.routeGuide, '시연 A · ' + dispatch.direction + '\n하차 · ' + selectedDestination);
      for (const { trip, eta, button } of view.departureRows) {
        const plannedWait = view.channel === 'mobile' ? waitingOffset : 0;
        const vehicle = sim.vehicleAt(trip, elapsed);
        const atBoarding = plannedWait === 0 && vehicle.atStop && sim.stops[vehicle.index].boarding;
        const arrival = sim.nextBoarding(trip, elapsed, elapsed + plannedWait * dispatch.minute);
        const remaining = Math.ceil((arrival - elapsed) / dispatch.minute);
        setText(eta, atBoarding ? '도착 · 바로 탑승' : '모의 ' + remaining + '분 뒤');
        button.disabled = atBoarding;
      }
    } else {
      const trip = sim.trips.find(item => item.id === request.tripId);
      setText(view.status, statusLabels[phase]);
      view.status.classList.toggle('active-request', phase === 'waiting' || phase === 'arrived');
      setText(view.requestTrip, trip.title + ' · ' + request.destination);
      const waitingAt = request.waitingAt ?? request.createdAt;
      const waitFrom = (waitingAt - state.dispatchWindow.start) / dispatch.minute;
      const waitOffset = (waitingAt - request.createdAt) / dispatch.minute;
      const currentWindow = request.windowId === state.dispatchWindow.id;
      const waitLabel = currentWindow
        ? '모의 ' + dispatch.timeLabel(Math.floor(waitFrom), state.dispatchWindow.hour)
        : waitOffset ? '요청 후 모의 ' + waitOffset + '분' : '요청 시점';
      setText(view.requestWaiting, '대기 시작 신고 · ' + waitLabel);
      const remaining = Math.ceil((request.boardAt - elapsed) / dispatch.minute);
      const etaFrom = Math.ceil((request.boardAt - state.dispatchWindow.start) / dispatch.minute);
      const arrivalLabel = currentWindow ? dispatch.timeLabel(etaFrom, state.dispatchWindow.hour) + ' · ' : '';
      setText(view.requestPosition, phase === 'waiting'
        ? '버스 도착 예정 · 모의 ' + arrivalLabel + remaining + '분 뒤'
        : phase === 'arrived' ? dispatch.stopNames[0] + ' 도착' : '');
      view.requestPosition.hidden = phase !== 'waiting' && phase !== 'arrived';
      const delivery = sim.deliveryState(request, elapsed, Date.now() + clockOffset);
      view.delivery.hidden = guided || phase !== 'waiting';
      view.delivery.dataset.deliveryState = delivery;
      setText(view.delivery, deliveryLabels[delivery] ? deliveryLabels[delivery] + ' · ' + request.attempts + '회 전송' : '');
      view.retry.hidden = guided || delivery !== 'unconfirmed';
      const cancelled = phase === 'cancelled';
      view.boardingIntent.hidden = phase === 'departed';
      view.keepRequest.setAttribute('aria-pressed', String(!cancelled));
      view.cancelRequest.setAttribute('aria-pressed', String(cancelled));
      setText(view.boardingHint, cancelled
        ? '다시 타려면 ‘탑승 가능’을 눌러 새 요청을 시작하세요.'
        : '‘탑승 불가능’을 누르면 승차 요청이 취소됩니다.');
      view.again.hidden = phase !== 'departed';
    }
    view.showPhone.hidden = !integrated || view.channel !== 'kiosk' || !request || phase === 'cancelled';
    view.notify.hidden = mode !== 'mobile' || !request || phase !== 'waiting' || !!registration;
    view.alertGroup.hidden = view.channel !== 'mobile' || !request || phase === 'cancelled';
    if (view.channel === 'mobile') renderAlerts(view, request, elapsed);
  }

  function renderAlerts(view, request, elapsed) {
    const notices = sim.reachedAlerts(request, elapsed);
    const signature = (request?.id ?? '') + '/' + notices.length;
    if (view.alerts.dataset.signature === signature) return;
    view.alerts.dataset.signature = signature;
    view.alerts.replaceChildren(...(notices.length ? [...notices].reverse().map(notice => {
      const item = element('div', undefined, notice.before < 2 * sim.stopInterval ? 'notice urgent' : 'notice');
      item.append(element('strong', notice.title), element('span', notice.detail));
      return item;
    }) : [element('p', '차량이 가까워지면 알림이 표시됩니다.', 'notice-empty')]));

    for (const notice of notices) {
      const tag = state.session + '/' + request.id + '/' + notice.before;
      if (seenNotifications.has(tag)) continue;
      seenNotifications.add(tag);
      if (notificationsInitialized && registration && notificationView === view) {
        registration.showNotification(notice.title, { body: notice.detail, icon: './icon.png', tag, data: { url: location.href } }).catch(() => {
          setNotificationStatus(view, '기기에서 알림을 표시할 수 없습니다. 이 화면에서 도착 알림을 확인하세요.');
        });
      }
    }
  }

  function renderShops(request, elapsed) {
    const eta = Math.max(0, Math.ceil((request.boardAt - elapsed) / 1000));
    const stay = Math.max(0, eta - 7);
    setText(byId('shop-guidance'), stay
      ? '모의 도착까지 ' + eta + '분입니다. 도보 왕복 4분과 복귀 여유 3분을 빼면 ' + stay + '분을 이용할 수 있습니다.'
      : '버스가 가까워졌습니다. 탑승 정류장으로 돌아오세요.');
    for (const button of byId('shops').querySelectorAll('button')) button.disabled = !stay || Boolean(selectedShop);
    setText(byId('shop-result'), selectedShop ? selectedShop + ' 이용 시나리오 선택됨' : '');
  }

  function setNotificationStatus(view, message) {
    setText(view.notificationStatus, message);
    view.notificationStatus.hidden = false;
  }

  async function enableNotifications(view) {
    if (!window.isSecureContext || !('Notification' in window) || !('serviceWorker' in navigator)) {
      setNotificationStatus(view, '이 연결에서는 도착 알림을 화면에 표시합니다. 시스템 알림은 보안 연결에서 사용할 수 있습니다.');
      return;
    }
    try {
      if (await Notification.requestPermission() !== 'granted') {
        setNotificationStatus(view, '시스템 알림 권한을 확인해 주세요. 화면 알림은 계속 표시됩니다.');
        return;
      }
      await navigator.serviceWorker.register('./sw.js');
      registration = await navigator.serviceWorker.ready;
      notificationView = view;
      setNotificationStatus(view, '시스템 알림을 켰습니다. 시연 중 이 페이지를 열어 주세요.');
      render();
    } catch {
      setNotificationStatus(view, '이 환경에서는 화면 알림을 사용합니다.');
    }
  }

  function render() {
    const elapsed = currentElapsed();
    if (driverMode) {
      renderTerminal(elapsed);
      return;
    }
    if (effectsMode) {
      renderComparison(elapsed);
      return;
    }
    if (integrated) {
      renderDriverAndRoute(elapsed);
      paintMotion(elapsed);
      if (!guided) drawLink('qr', 'mobile-link', 'qr-help');
    }

    const request = requestForUser();
    const phase = request ? sim.requestStage(request, elapsed) : '';
    if (integrated) renderDemoFlow(request, phase, elapsed);
    for (const view of views) setDevice(view, request, phase, elapsed);
    const active = phase === 'waiting' || phase === 'arrived';
    const showShops = active && (integrated ? byId('sim-phone').hidden || phoneScanned : mode === 'mobile' && phoneScanned);
    byId('shops-card').hidden = !showShops;
    byId('sim-stores').hidden = !showShops;
    byId('handoff-card').hidden = !active || mode !== 'kiosk';
    byId('mobile-demo').hidden = !active || mode !== 'mobile' || shared || !phoneScanned;
    if (mode === 'mobile') {
      setText(byId('rider-title'), phoneScanned ? '어디로 가시나요?' : '정류장 QR로 시작');
      byId('rider-stop').hidden = !phoneScanned;
    }
    if (showShops) renderShops(request, elapsed);
    if (!byId('handoff-card').hidden) drawLink('handoff-qr', 'handoff-link', 'handoff-guidance', request);
  }

  function createRiderDevice(host, channel) {
    const frame = byId('rider-device').content.firstElementChild.cloneNode(true);
    frame.classList.add(channel === 'kiosk' ? 'kiosk-frame' : 'phone-frame');
    const view = Object.fromEntries([...frame.querySelectorAll('[data-part]')].map(node => {
      return [node.dataset.part.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), node];
    }));
    view.channel = channel;
    view.deviceTitle.textContent = channel === 'kiosk' ? '승차 요청기' : '대구 버스랩';
    host.append(frame);
    if (channel === 'mobile') {
      view.stop.textContent = 'QR 스캔 완료 · 탑승 정류장 A';
      view.stop.classList.add('scan-complete');
      // This code represents the station in the simulated camera. The station QR links to the actual page.
      globalThis.StationQR.draw(view.scanCode, stopId);
      view.scanButton.addEventListener('click', () => {
        phoneScanned = true;
        render();
        const next = requestForUser() ? view.status : view.destinationButtons[0];
        next.focus({ preventScroll: integrated });
      });
      view.waitingSelect.replaceChildren(...sim.waitingOffsets.map(offset =>
        new Option(offset ? '모의 ' + offset + '분 뒤' : '지금 정류장에서 대기', String(offset))));
      view.waitingSelect.addEventListener('change', () => {
        waitingOffset = Number(view.waitingSelect.value);
        render();
      });
    }
    view.destinationButtons = sim.destinations.map(name => {
      const button = element('button', name, 'destination');
      button.type = 'button';
      button.dataset.destination = name;
      button.addEventListener('click', () => {
        selectedDestination = name;
        render();
      });
      view.destinations.append(button);
      return button;
    });
    view.departureRows = sim.trips.map(trip => {
      const row = element('div', undefined, 'departure');
      const info = element('div', undefined, 'departure-description');
      const eta = element('small');
      info.append(element('strong', trip.number), eta);
      const button = element('button', '요청', 'device-action solid');
      button.type = 'button';
      button.setAttribute('aria-label', trip.number + ' 승차 요청');
      button.addEventListener('click', async () => {
        if (pending || !selectedDestination) return;
        const plannedWait = channel === 'mobile' ? waitingOffset : 0;
        if (!pendingReservation || pendingReservation.tripId !== trip.id || pendingReservation.destination !== selectedDestination
          || pendingReservation.channel !== channel || pendingReservation.waitingOffset !== plannedWait) {
          pendingReservation = { type: 'reserve', id: newId(), tripId: trip.id, destination: selectedDestination, channel, waitingOffset: plannedWait };
        }
        const reservation = pendingReservation;
        if (!await perform(reservation)) return;
        pendingReservation = null;
        riderRequestId = reservation.id;
        setStored(phoneKey, reservation.id);
        selectedShop = '';
        if (integrated) selectedTrip = trip;
        render();
        view.status.focus({ preventScroll: integrated });
      });
      row.append(info, button);
      view.departures.append(row);
      return { trip, eta, button };
    });
    view.retry.addEventListener('click', () => perform({ type: 'retry', id: riderRequestId }));
    const startNewRequest = (destination = null) => {
      riderRequestId = null;
      pendingReservation = null;
      selectedDestination = destination;
      waitingOffset = 0;
      setStored(phoneKey, null);
      if (mode === 'mobile' && params.has('r')) {
        params.delete('r');
        try {
          history.replaceState(history.state, '', '?mode=mobile&stop=' + stopId);
        } catch { /* The current page can continue if the browser locks the local file URL. */ }
      }
      byId('sim-stores').open = false;
      selectedShop = '';
      view.notificationStatus.hidden = true;
      render();
      const next = view.destinationButtons.find(button => button.dataset.destination === destination) ?? view.destinationButtons[0];
      next.focus({ preventScroll: integrated });
    };
    view.again.addEventListener('click', () => startNewRequest());
    view.keepRequest.addEventListener('click', () => {
      const request = requestForUser();
      if (request?.cancelled) startNewRequest(request.destination);
    });
    view.cancelRequest.addEventListener('click', async () => {
      const request = requestForUser();
      if (!request || request.cancelled) return;
      if (await perform({ type: 'cancel', id: request.id }) && !view.request.hidden) {
        view.status.focus({ preventScroll: integrated });
      }
    });
    view.notify.addEventListener('click', () => enableNotifications(view));
    view.showPhone.addEventListener('click', () => {
      showPassengerDevice('mobile');
      render();
      const phone = views.find(item => item.channel === 'mobile');
      (phoneScanned ? phone.status : phone.scanButton).focus({ preventScroll: true });
    });
    views.push(view);
  }

  function initDashboard() {
    byId('dashboard').hidden = false;
    byId('sim-stores').append(byId('shops-card'));
    createRiderDevice(byId('sim-kiosk'), 'kiosk');
    createRiderDevice(byId('sim-phone'), 'mobile');
    for (const button of document.querySelectorAll('[data-device-mode]')) {
      button.addEventListener('click', () => {
        showPassengerDevice(button.dataset.deviceMode);
        render();
      });
    }
    showPassengerDevice('kiosk');
    for (const stop of sim.stops) {
      const node = element('li', undefined, 'loop-stop' + (stop.boarding ? ' boarding-stop' : ''));
      const label = element('span', stop.label, 'loop-stop-label');
      if (stop.label !== stop.name) label.title = stop.name;
      node.append(element('i', undefined, 'loop-stop-dot'), label);
      stopNodes.push(node);
    }
    byId('loop-stops').replaceChildren(...stopNodes);
    for (const [index, trip] of sim.trips.entries()) {
      const vehicleClass = 'vehicle-' + (index + 1);
      const marker = element('span', undefined, 'vehicle-marker ' + vehicleClass);
      marker.append(element('i', undefined, 'bus-icon'), element('strong', String(index + 1)));
      byId('loop-vehicles').append(marker);
      const button = element('button', undefined, 'vehicle-select ' + vehicleClass);
      button.type = 'button';
      const label = element('span');
      button.append(element('strong', trip.number), label);
      button.addEventListener('click', () => {
        selectedTrip = trip;
        render();
      });
      byId('vehicle-controls').append(button);
      const terminal = element(guided ? 'div' : 'a', undefined, 'driver-terminal');
      if (!guided) {
        terminal.href = '?mode=driver&vehicle=' + trip.id;
        terminal.target = '_blank';
        terminal.rel = 'noopener';
      }
      const terminalStatus = element('span');
      terminal.append(element('strong', trip.number + ' 기사 단말'), terminalStatus);
      byId('driver-terminals').append(terminal);
      vehicles.push({ trip, marker, button, label, terminal, terminalStatus });
    }
    const canvas = byId('driver-world');
    driverScene = globalThis.createDriverScene(canvas);
    driverScene.resize();
    resizeTrack();
    const resize = new ResizeObserver(entries => {
      if (entries.some(entry => entry.target === canvas)) driverScene.resize();
      resizeTrack();
    });
    resize.observe(canvas);
    resize.observe(byId('loop-map'));
    byId('advance').addEventListener('click', () => perform({ type: 'advance', tripId: selectedTrip.id }));
    byId('toggle-run').addEventListener('click', () => perform({ type: 'set-running', running: state.clock.startedAt === null }));
    byId('reset').addEventListener('click', async () => {
      if (!await perform({ type: 'reset' })) return;
      selectedTrip = sim.trips[0];
      pendingReservation = null;
      riderRequestId = null;
      selectedDestination = null;
      waitingOffset = 0;
      phoneScanned = false;
      setStored(phoneKey, null);
      selectedShop = '';
      byId('sim-stores').open = false;
      showPassengerDevice('kiosk');
      render();
    });
    window.addEventListener('hashchange', () => {
      if (location.hash === '#dispatch') location.replace('?mode=effects#dispatch');
    });
    if (guided) initStory();
  }

  function initEffects() {
    byId('effects').hidden = false;
    document.title = '기대 효과 · 대구 버스랩';
    const weekday = byId('dispatch-weekday');
    const hour = byId('dispatch-hour');
    const scenario = byId('scenario');
    const waveAt = byId('wave-start');
    const capture = byId('request-capture');
    weekday.replaceChildren(...dispatch.weekdayNames.map((name, index) => new Option(name, String(index))));
    hour.replaceChildren(...dispatch.startHours.map(start => new Option(dispatch.timeLabel(0, start), String(start))));
    waveAt.replaceChildren(...dispatch.waveStarts.map(start => new Option('시작 ' + start + '분 뒤', String(start))));
    capture.replaceChildren(...dispatch.captureRates.map(rate => new Option(rate + '%', String(rate))));
    for (const control of [weekday, hour, scenario, waveAt, capture]) {
      control.addEventListener('change', async () => {
        const action = {
          type: 'configure-dispatch', weekday: Number(weekday.value), hour: Number(hour.value), scenario: scenario.value,
          waveAt: Number(waveAt.value), capture: Number(capture.value),
        };
        if (!await perform(action)) {
          comparisonState = null;
          render();
        }
      });
    }
    byId('open-input').addEventListener('click', () => perform({ type: 'open-dispatch' }));
    for (const [id, type] of [
      ['close-input', 'close-dispatch'], ['apply-plan', 'approve'], ['decline-plan', 'decline-dispatch'], ['next-run-event', 'next-dispatch-event'],
    ]) {
      byId(id).addEventListener('click', () => perform({ type, windowId: state.dispatchWindow.id }));
    }
  }

  function storyState() {
    const initial = sim.initialState();
    initial.clock.startedAt = null;
    return initial;
  }

  function storyFocus(panel, note) {
    const dashboard = byId('dashboard');
    dashboard.dataset.storyFocus = panel;
    storyNote = note;
    render();
    if (panel && matchMedia('(max-width: 680px)').matches) {
      dashboard.querySelector('.' + panel + '-panel').scrollIntoView({ block: 'nearest' });
    }
  }

  function storyTransition(action) {
    state = sim.transition(state, action).state;
  }

  function stopStory(note = '', panel = '') {
    clearTimeout(storyTimer);
    storyPlaying = false;
    storyTransition({ type: 'set-running', running: false });
    byId('story-play').textContent = '자동 시연 다시 보기';
    storyFocus(panel, note);
  }

  function playStory() {
    state = storyState();
    riderRequestId = null;
    selectedDestination = null;
    waitingOffset = 0;
    selectedTrip = sim.trips[0];
    phoneScanned = false;
    selectedShop = '';
    byId('sim-stores').open = false;
    showPassengerDevice('mobile');
    storyPlaying = true;
    byId('story-play').textContent = '자동 시연 멈추기';
    storyFocus('passenger', '휴대폰으로 정류장 QR을 스캔합니다.');

    const scenes = [
      [2200, () => {
        phoneScanned = true;
        storyFocus('passenger', '정류장이 확인됐습니다. 휴대폰에서 목적지를 고릅니다.');
      }],
      [1400, () => {
        selectedDestination = sim.destinations[1];
        storyFocus('passenger', '환승센터로 가는 1호차에 승차 요청을 보냅니다.');
      }],
      [2300, () => {
        riderRequestId = newId();
        storyTransition({ type: 'reserve', id: riderRequestId, tripId: selectedTrip.id, destination: selectedDestination, channel: 'mobile' });
        storyFocus('driver', '1호차 기사 화면에 승차 요청이 표시됩니다.');
      }],
      [2500, () => {
        selectedTrip = sim.trips[1];
        storyFocus('driver', '2호차 기사 화면은 승차 요청 없음입니다.');
      }],
      [3000, () => {
        selectedTrip = sim.trips[0];
        storyTransition({ type: 'advance', tripId: selectedTrip.id });
        storyTransition({ type: 'set-running', running: true });
        storyFocus('passenger', '1호차가 두 정류장 전과 한 정류장 전에 도착하면 휴대폰에 알립니다.');
      }],
      [9500, () => storyFocus('passenger', '버스가 두 정류장 전입니다. 복귀를 준비합니다.')],
      [9300, () => stopStory('휴대폰에 직전 정류장 도착 알림이 표시됐습니다.', 'passenger')],
    ];

    function schedule(index) {
      if (!storyPlaying || index === scenes.length) return;
      const [delay, show] = scenes[index];
      storyTimer = setTimeout(() => {
        show();
        schedule(index + 1);
      }, delay);
    }
    schedule(0);
  }

  function initStory() {
    const button = byId('story-play');
    button.hidden = false;
    byId('story-link').hidden = true;
    document.querySelector('.station-qr').hidden = true;
    button.addEventListener('click', () => {
      if (storyPlaying) stopStory();
      else playStory();
    });
    byId('dashboard').addEventListener('click', event => {
      const control = event.target.closest('a, button, select, summary');
      if (storyPlaying && control && control !== button) stopStory();
    }, { capture: true });
  }

  function renderTerminal(elapsed) {
    const time = Date.now();
    const available = serverChecked && !terminalPaused && (!shared || time - lastSync < sim.retryWait);
    const requests = available ? sim.boardingRequests(state, terminalTrip, elapsed) : [];
    setText(byId('terminal-trip'), terminalTrip.title);
    setText(byId('terminal-status'), available ? (requests.length ? '승차 요청 있음' : '승차 요청 없음') : '수신 대기');
    byId('terminal-notice').classList.toggle('has-request', requests.length > 0);
    setText(byId('terminal-connection'), terminalPaused ? '단말 연결 일시 중지'
      : !available ? '연결 상태 확인 중' : shared ? '시연 서버 연결 · 자동 수신' : '같은 브라우저에서 자동 수신');
    setText(byId('terminal-toggle'), terminalPaused ? '단말 다시 연결' : '연결 일시 중지');
    if (!available || pending || time - lastReceiptAttempt < 700) return;
    const ids = requests.filter(request => request.acknowledgedAt === null).slice(0, 100).map(request => request.id);
    if (!ids.length) return;
    lastReceiptAttempt = time;
    void perform({ type: 'driver-receive', tripId: terminalTrip.id, ids }, true);
  }

  function initTerminal() {
    byId('terminal').hidden = false;
    const title = terminalTrip.number + ' 기사 단말';
    setText(byId('terminal-title'), title);
    setText(byId('terminal-description'), terminalTrip.number + '의 승차 요청을 수신하면 탑승객 화면에 확인이 표시됩니다.');
    document.title = title + ' · 대구 버스랩';
    byId('terminal-toggle').addEventListener('click', () => {
      terminalPaused = !terminalPaused;
      if (!terminalPaused) {
        lastReceiptAttempt = 0;
        if (shared) {
          lastSync = 0;
          void connectShared().then(render);
        } else {
          state = readLocal(state);
        }
      }
      render();
    });
  }

  function initStandalone() {
    byId('rider').hidden = false;
    byId('rider-mode').textContent = mode === 'kiosk' ? '정류장 키오스크' : '휴대폰 승차 요청';
    createRiderDevice(byId('standalone-device'), mode);
    byId('mobile-advance').addEventListener('click', () => {
      const request = requestForUser();
      if (request) perform({ type: 'advance', tripId: request.tripId });
    });
    if (mode === 'mobile' && params.has('stop') && params.get('stop') !== stopId) showMessage('탑승 정류장 A의 시연 화면을 열었습니다.');
  }

  function initShops() {
    byId('shops').replaceChildren(...['편의점', '카페'].map(name => {
      const row = element('div', undefined, 'shop-item');
      const label = element('div');
      label.append(element('strong', name), element('small', '도보 2분 · 가상 상가'));
      const button = element('button', '이용 시연', 'button secondary');
      button.type = 'button';
      button.addEventListener('click', () => {
        selectedShop = name;
        render();
      });
      row.append(label, button);
      return row;
    }));
  }

  function importHandoff() {
    if (params.has('stop') && params.get('stop') !== stopId) return;
    const id = validId(params.get('r'));
    if (!id) return;
    if (requestForUser()) {
      setStored(phoneKey, id);
      return;
    }
    if (shared || !params.has('t') || !params.has('d')) return;
    const trip = sim.trips[Number(params.get('t'))];
    const destination = sim.destinations[Number(params.get('d'))];
    if (!trip || !destination) return;
    const readNumber = key => /^[a-z0-9]{1,7}$/.test(params.get(key) ?? '') ? parseInt(params.get(key), 36) : NaN;
    const boardAt = readNumber('b') * sim.stopInterval;
    const createdAt = readNumber('c') * 1000;
    const elapsed = params.has('e') ? readNumber('e') * 1000 : createdAt;
    const imported = sim.initialState(state.session + 1);
    if (Number.isFinite(boardAt) && Number.isFinite(createdAt) && Number.isFinite(elapsed) && createdAt <= elapsed && createdAt < boardAt) {
      imported.clock.elapsed = elapsed;
      imported.requests.push({
        id, tripId: trip.id, destination, channel: 'kiosk', windowId: 0,
        createdAt, waitingAt: createdAt, boardAt, sentAt: Date.now(), attempts: 1, acknowledgedAt: null, cancelled: false, cancelledAt: null,
      });
      state = imported;
    } else {
      state = sim.transition(imported, { type: 'reserve', id, tripId: trip.id, destination, channel: 'kiosk' }).state;
    }
    riderRequestId = id;
    setStored(phoneKey, id);
    setStored(storageKey, JSON.stringify(state));
  }

  const nav = driverMode
    ? document.querySelector('[data-vehicle="' + terminalTrip.id + '"]')
    : document.querySelector('[data-nav="' + mode + '"]');
  nav.setAttribute('aria-current', 'page');
  byId('intro').hidden = mode !== 'intro';
  if (mode === 'intro') return;
  reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  if (integrated) {
    chooseBookedTrip();
    initDashboard();
    let lastFrame = 0;
    const animate = time => {
      if (!reducedMotion.matches && state.clock.startedAt !== null && time - lastFrame >= 32) {
        paintMotion(currentElapsed());
        lastFrame = time;
      }
      requestAnimationFrame(animate);
    };
    requestAnimationFrame(animate);
  } else if (driverMode) {
    initTerminal();
  } else if (effectsMode) {
    initEffects();
  } else {
    initStandalone();
  }
  if (!driverMode && !effectsMode) initShops();
  render();
  if (guided) playStory();
  window.addEventListener('storage', event => {
    if (guided || shared || terminalPaused || event.key !== storageKey) return;
    state = readLocal(state);
    render();
  });
  connectionReady = connectShared(true).then(connected => {
    if (mode === 'mobile') importHandoff();
    serverChecked = true;
    render();
    notificationsInitialized = true;
    if (connected) setInterval(connectShared, 700);
    return connected;
  });
  setInterval(render, 260);
}());
