(function (root) {
  'use strict';

  const roadDepth = 180;
  const traffic = [
    { lane: 0.58, depth: 27, speed: 5.2, body: '#b34d46' },
    { lane: -0.58, depth: 66, speed: -9.1, body: '#dce4eb' },
    { lane: 0.63, depth: 103, speed: 7.4, body: '#41677d' },
  ];

  function wrap(value, range) {
    return (value % range + range) % range;
  }

  function polygon(context, color, points) {
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points.slice(1)) context.lineTo(x, y);
    context.closePath();
    context.fill();
  }

  function point(view, across, depth) {
    const scale = 12 / (Math.max(depth, 0) + 12);
    const curve = view.bend * (1 - scale) ** 2 * view.width * 0.19;
    return [
      view.width * 0.52 + curve + (across - 0.36) * view.width * 0.51 * scale,
      view.horizon + (view.height - view.horizon) * scale,
    ];
  }

  function strip(context, view, left, right, near, far, color) {
    const edge = Array.from({ length: 7 }, (_, index) => near + (far - near) * index / 6);
    const points = edge.map(depth => point(view, left, depth));
    points.push(...edge.reverse().map(depth => point(view, right, depth)));
    polygon(context, color, points);
  }

  function scenery(context, view) {
    const { width, height, horizon } = view;
    const sky = context.createLinearGradient(0, 0, 0, horizon + 15);
    sky.addColorStop(0, '#79a9ca');
    sky.addColorStop(1, '#e4e8d6');
    context.fillStyle = sky;
    context.fillRect(0, 0, width, height);

    const ridge = [[0, .93], [.10, .80], [.18, .82], [.30, .68], [.43, .81], [.57, .73], [.69, .86], [.82, .71], [.93, .77], [1, .87]];
    polygon(context, '#81978d', [[0, horizon + 2], ...ridge.map(([x, y]) => [x * width, y * horizon]), [width, horizon + 2]]);
    const ground = context.createLinearGradient(0, horizon, 0, height);
    ground.addColorStop(0, '#8c9974');
    ground.addColorStop(1, '#586e47');
    context.fillStyle = ground;
    context.fillRect(0, horizon, width, height - horizon);
  }

  function paintRoad(context, view, travel) {
    const asphalt = context.createLinearGradient(0, view.horizon, 0, view.height);
    asphalt.addColorStop(0, '#747f82');
    asphalt.addColorStop(1, '#373e47');
    strip(context, view, -1.32, 1.32, 0, roadDepth, '#a8ac98');
    strip(context, view, -1.17, 1.17, 0, roadDepth, asphalt);
    for (const edge of [-1.04, 1.04]) {
      strip(context, view, edge - .015, edge + .015, 0, roadDepth, '#dde0cf');
    }
    for (let depth = -wrap(travel, 14); depth < roadDepth - 6; depth += 14) {
      if (depth + 6 > 0) strip(context, view, -.016, .016, Math.max(0, depth), depth + 6, '#e7e3cf');
    }
  }

  function paintRoadside(context, view, travel) {
    for (const side of [-1, 1]) {
      const structures = [14, 50, 86, 122, 158].map(distance => 4 + wrap(distance - travel + side * 13, 170)).sort((a, b) => b - a);
      for (const depth of structures) {
        const [x, y] = point(view, side * 1.88, depth);
        const unit = view.height * 0.14 * (12 / (depth + 12));
        const color = side === -1 ? '#aeb8aa' : '#a0b1b1';
        context.fillStyle = color;
        context.fillRect(x - unit, y - unit * .64, unit * 2, unit * .64);
        polygon(context, '#667d79', [[x - unit * 1.12, y - unit * .64], [x - unit * .69, y - unit * .88], [x + unit * 1.12, y - unit * .88], [x + unit, y - unit * .64]]);
        context.fillStyle = '#71857e';
        context.fillRect(x - unit * .4, y - unit * .41, unit * .79, unit * .41);

        const [pole, base] = point(view, side * 1.41, depth);
        context.strokeStyle = '#536367';
        context.lineWidth = Math.max(.7, unit * .065);
        context.beginPath();
        context.moveTo(pole, base);
        context.lineTo(pole, base - unit * 1.71);
        context.lineTo(pole - side * unit * .31, base - unit * 1.85);
        context.stroke();
      }
    }
  }

  function paintTraffic(context, view, travel, time) {
    const vehicles = traffic.map(car => ({
      ...car, distance: 4 + wrap(car.depth + time * car.speed - travel * .58, 122),
    })).sort((a, b) => b.distance - a.distance);

    for (const car of vehicles) {
      const [x, y] = point(view, car.lane, car.distance);
      const [edge] = point(view, car.lane + .26, car.distance);
      const half = edge - x;
      const height = half * 1.19;
      context.globalAlpha = Math.min(1, (car.distance - 4) / 9, (126 - car.distance) / 14);
      context.fillStyle = '#202c2c65';
      context.beginPath();
      context.ellipse(x, y + 1, half * 1.1, height * .18, 0, 0, Math.PI * 2);
      context.fill();
      polygon(context, car.body, [
        [x - half, y], [x - half, y - height * .57], [x - half * .6, y - height],
        [x + half * .6, y - height], [x + half, y - height * .57], [x + half, y],
      ]);
      polygon(context, '#2f4350', [
        [x - half * .71, y - height * .55], [x - half * .48, y - height * .84],
        [x + half * .48, y - height * .84], [x + half * .71, y - height * .55],
      ]);
      context.fillStyle = car.speed < 0 ? '#fff6cf' : '#ff9181';
      context.fillRect(x - half * .87, y - height * .33, half * .30, height * .17);
      context.fillRect(x + half * .57, y - height * .33, half * .30, height * .17);
      context.fillStyle = '#dee1d8';
      context.fillRect(x - half * .24, y - height * .24, half * .48, height * .12);
    }
    context.globalAlpha = 1;
  }

  function createDriverScene(canvas) {
    const context = canvas.getContext('2d');
    let view;
    function resize() {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!context || !width || !height) return;
      const ratio = Math.min(2, root.devicePixelRatio || 1);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      view = { width, height, horizon: height * .43, bend: 0 };
    }

    function draw(progress, elapsed, bend) {
      if (!view) return;
      view.bend = bend;
      const travel = progress * 420;
      scenery(context, view);
      paintRoad(context, view, travel);
      paintRoadside(context, view, travel);
      paintTraffic(context, view, travel, elapsed / 1000);
    }

    return { resize, draw };
  }

  root.createDriverScene = createDriverScene;
}(globalThis));
