/* L0.5 · 水下小鱼：歌词下方稀疏游动的俯视锦鲤剪影，大小不一、摆尾游动。
   造型参考俯视锦鲤：圆钝鱼头 + 细长流线的鱼身，仅一对收小的后掠胸鳍，
   以及小一号的分叉纱尾；整体用贝塞尔曲线勾成平滑剪影，颜色与歌词同色（LM.INK），
   靠极低透明度隐约浮现，只填补空白、不抢歌词。
   游动按俯视朝向推进：减速弧线掉头、双向游动，摆尾、胸鳍轻扇。
   自包含，只依赖 util.js 的数学工具。 */
(function () {
  const LM = window.LM;

  const FISH = {
    count: 5,                // 小鱼数量（5 条，稀疏点缀）
    color: LM.INK,           // 与歌词同色（暖米白）
    alpha: [0.10, 0.22],     // 透明度范围（克制，不抢歌词）
    size: [78, 138],         // 全长尺度范围：5 条按梯度铺开，有大有小（屏上约 ×0.28 → 22～39px）；最小保持原样，最大鱼收小一档
    bandY: [0.63, 0.93],     // 游动带：歌词（lyricMainY=0.5）下方的空白区
    speed: [28, 62],         // 游速（设计坐标/秒）
    wobble: [0.16, 0.30],    // 游动方向左右摆动的幅度（弧度），轨迹是缓和的 S 形
    wobbleSpeed: [0.3, 0.62], // 摆动频率（慢，像在水里漂游）
    turnEvery: [10, 18],     // 隔多少秒主动掉头一次（碰壁时也会提前掉头）
    turnSec: [4.5, 12],      // 掉头转身时长范围：按「弧线半径≈0.75 倍鱼长」反推，边游边拐，不原地打转
    tailSpeed: [3.0, 5.0],   // 摆尾频率
    finSpeed: [1.1, 1.9],    // 胸鳍轻扇频率
  };

  /* 以原点为鱼身中心、朝右（吻端 +x）画一条俯视锦鲤剪影，size 为全长参考尺度：
     - 鱼身：圆钝鱼头、细长流线身、向尾柄缓缓收细（身长约为身宽的 4 倍）
     - 胸鳍：仅一对向后飘的长鳍，挂在肩部枢轴上，可轻扇
     - 尾鳍：独立容器挂在尾柄，两叶分叉的小纱尾，绕尾柄左右摆动
     所有部件都是同一块不透明纯色；整条鱼启用 PixiJS 渲染组（renderGroup），
     先把自己画成一张完整剪影再统一乘透明度，这样部件交叠处不会叠出深色接缝，
     转动时尾鳍 / 胸鳍的根部仍压在鱼身里，也不会露出缝隙。 */
  function makeFish(size, color) {
    const s = size;
    const c = new PIXI.Container();
    if (c.enableRenderGroup) c.enableRenderGroup();   // 合并整条鱼为单一剪影，透明度只在整鱼上生效

    // ── 尾鳍：分叉双叶纱尾（收小一号，不再抢鱼身），绕尾柄（枢轴）左右摆动 ──
    const tail = new PIXI.Container();
    tail.position.set(-s * 0.24, 0);
    const tailG = new PIXI.Graphics();
    tailG.moveTo(s * 0.035, 0);
    tailG.bezierCurveTo(-s * 0.05, -s * 0.04, -s * 0.11, -s * 0.09, -s * 0.17, -s * 0.13);   // 尾柄接上叶外缘
    tailG.bezierCurveTo(-s * 0.26, -s * 0.19, -s * 0.35, -s * 0.23, -s * 0.44, -s * 0.25);   // 上叶外缘到尖端
    tailG.bezierCurveTo(-s * 0.36, -s * 0.16, -s * 0.28, -s * 0.07, -s * 0.19, 0);            // 上叶内缘收回分叉缺口
    tailG.bezierCurveTo(-s * 0.28, s * 0.07, -s * 0.36, s * 0.17, -s * 0.45, s * 0.26);      // 下叶内缘到尖端
    tailG.bezierCurveTo(-s * 0.33, s * 0.23, -s * 0.23, s * 0.17, -s * 0.15, s * 0.12);      // 下叶外缘回尾柄
    tailG.bezierCurveTo(-s * 0.10, s * 0.08, -s * 0.04, s * 0.035, s * 0.035, 0);
    tailG.closePath();
    tailG.fill({ color });
    tail.addChild(tailG);
    c.addChild(tail);

    // ── 鱼身：圆钝头 → 细长流线身 → 细尾柄（身长远大于身宽）──
    const body = new PIXI.Graphics();
    body.moveTo(s * 0.55, 0);                                                               // 吻端
    body.bezierCurveTo(s * 0.55, -s * 0.045, s * 0.50, -s * 0.078, s * 0.43, -s * 0.090);  // 圆钝头部上缘
    body.bezierCurveTo(s * 0.35, -s * 0.101, s * 0.26, -s * 0.104, s * 0.16, -s * 0.092);  // 肩部略宽
    body.bezierCurveTo(s * 0.07, -s * 0.080, -s * 0.02, -s * 0.055, -s * 0.11, -s * 0.036); // 缓缓收向尾柄
    body.bezierCurveTo(-s * 0.16, -s * 0.026, -s * 0.21, -s * 0.018, -s * 0.26, -s * 0.013);
    body.lineTo(-s * 0.26, s * 0.013);
    body.bezierCurveTo(-s * 0.21, s * 0.018, -s * 0.16, s * 0.026, -s * 0.11, s * 0.036);  // 下缘镜像回吻端
    body.bezierCurveTo(-s * 0.02, s * 0.055, s * 0.07, s * 0.080, s * 0.16, s * 0.092);
    body.bezierCurveTo(s * 0.26, s * 0.104, s * 0.35, s * 0.101, s * 0.43, s * 0.090);
    body.bezierCurveTo(s * 0.50, s * 0.078, s * 0.55, s * 0.045, s * 0.55, 0);
    body.closePath();
    body.fill({ color });
    c.addChild(body);

    // ── 胸鳍：仅一对，向后飘的长鳍，绕肩部枢轴轻扇（下鳍用 scale.y 镜像）──
    const fins = [];
    for (const side of [-1, 1]) {
      const fin = new PIXI.Container();
      fin.position.set(s * 0.20, side * s * 0.080);
      // 上鳍(side=-1)不镜像，下鳍(side=1)镜像；整体按 0.72 收小，鳍不抢细长的鱼身
      fin.scale.set(0.72, -side * 0.72);
      const g = new PIXI.Graphics();
      g.moveTo(s * 0.03, 0);
      // 前缘：自肩部向后外方飘出，先外张再向后收，末端收成尖（贴合细长身形）
      g.bezierCurveTo(-s * 0.01, -s * 0.10, -s * 0.17, -s * 0.215, -s * 0.36, -s * 0.225);
      // 后缘：自尖端弯回鳍根，形成薄叶片般的鳍
      g.bezierCurveTo(-s * 0.25, -s * 0.125, -s * 0.11, -s * 0.05, -s * 0.02, s * 0.02);
      g.closePath();
      g.fill({ color });
      fin.addChild(g);
      c.addChild(fin);
      fins.push(fin);
    }

    return { c, tail, fins, body };
  }

  LM.FishLayer = class FishLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.fishes = [];
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      const D = LM.CONFIG.design;
      // 5 条鱼按尺寸梯度取值再打乱：保证一眼看出「有大有小」，不是随机出五条差不多的
      const sizes = [];
      for (let i = 0; i < FISH.count; i++) {
        const k = (i + 0.5) / FISH.count;
        sizes.push(LM.lerp(FISH.size[0], FISH.size[1], k) * LM.rand(0.94, 1.06));
      }
      for (let i = sizes.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = sizes[i]; sizes[i] = sizes[j]; sizes[j] = tmp;
      }
      for (let i = 0; i < FISH.count; i++) {
        const size = sizes[i];
        const f = makeFish(size, FISH.color);
        const dir = Math.random() < 0.5 ? 1 : -1;   // 初始朝向随机：有的朝左、有的朝右
        f.c.alpha = LM.rand(FISH.alpha[0], FISH.alpha[1]);
        f.tail.scale.x = LM.rand(0.85, 1.0);         // 尾长随鱼略有差异，且只往短里收
        this.root.addChild(f.c);
        // 活动范围按「整条鱼」算：ext 是鱼身/尾/鳍绕中心的最大半径，再留一点余白，
        // 这样无论游到哪、朝哪个方向转身，鱼都不会越出窗口边界
        const ext = size * 0.76;
        const xMin = ext + 14;
        const xMax = D.w - ext - 14;
        const yTop = FISH.bandY[0] * D.h;
        const yBot = Math.min(FISH.bandY[1] * D.h, D.h - ext - 14);
        const speed = LM.rand(FISH.speed[0], FISH.speed[1]);
        // 掉头时长按弧线半径反推：半圈弧长 πR = speed·0.94·turnSec，取 R≈0.75 倍鱼长，
        // 让每次回头都是在窗口里划出一道看得见的大弧线，而不是原地掉头
        const turnSec = LM.clamp((Math.PI * 0.75 * size) / (speed * 0.94), FISH.turnSec[0], FISH.turnSec[1]);
        this.fishes.push({
          c: f.c, tail: f.tail, fins: f.fins, dir, size, speed, turnSec,
          xMin, xMax, yTop, yBot,
          // 掉头弧线半径：speed·turnSec/π；距离边界还剩这个距离时就提前拐弯
          turnR: (speed * turnSec) / Math.PI,
          // 初始横向均匀铺开（带抖动），并限制在各自活动范围内
          x: LM.clamp(((i + 0.5) / FISH.count) * D.w + LM.rand(-D.w * 0.08, D.w * 0.08), xMin + 10, xMax - 10),
          y: LM.rand(yTop, yBot),
          heading: dir > 0 ? 0 : Math.PI,             // 当前朝向（弧度）
          cruise: dir > 0 ? 0 : Math.PI,              // 巡航朝向；掉头时沿弧线把它转过 π
          wobble: LM.rand(FISH.wobble[0], FISH.wobble[1]),
          wobbleSpeed: LM.rand(FISH.wobbleSpeed[0], FISH.wobbleSpeed[1]),
          wobbleSpeed2: LM.rand(FISH.wobbleSpeed[0], FISH.wobbleSpeed[1]) * 0.47,
          tailSpeed: LM.rand(FISH.tailSpeed[0], FISH.tailSpeed[1]),
          finSpeed: LM.rand(FISH.finSpeed[0], FISH.finSpeed[1]),
          phase: LM.rand(0, Math.PI * 2),
          // 掉头：倒计时到点后进入转身，cruise 在 turnSec 内匀速转过 ±π
          nextTurn: LM.rand(FISH.turnEvery[0], FISH.turnEvery[1]),
          turnLeft: 0,        // 剩余转身角度（0 表示未在掉头）
          turnRate: 0,        // 每秒转过的角度（带符号）
        });
      }
    }

    update(dt, t) {
      const still = this.reducedMotion.matches;

      for (const f of this.fishes) {
        if (!still) {
          // 掉头：到点或快碰到窗口边界时，沿弧线把巡航朝向转过半圈。
          // 转身期间保持大部分前进速度，鱼是「边游边拐一个大弯」，不在原地打转。
          if (f.turnLeft <= 0) {
            const cosH = Math.cos(f.cruise);
            const nearL = cosH < 0 && f.x <= f.xMin + f.turnR + 16;
            const nearR = cosH > 0 && f.x >= f.xMax - f.turnR - 16;
            if (nearL || nearR) {
              // 碰壁掉头方向转向游动带中线一侧，弧线自然弯回水域内
              const wantUp = f.y > (f.yTop + f.yBot) / 2;
              const turnDir = nearR ? (wantUp ? -1 : 1) : (wantUp ? 1 : -1);
              f.turnLeft = Math.PI;
              f.turnRate = (turnDir * Math.PI) / f.turnSec;
            } else {
              f.nextTurn -= dt;
              if (f.nextTurn <= 0) {
                const turnDir = Math.random() < 0.5 ? -1 : 1;
                f.turnLeft = Math.PI;
                f.turnRate = (turnDir * Math.PI) / f.turnSec;
              }
            }
          }
          let moveK = 1;
          if (f.turnLeft > 0) {
            const step = Math.min(f.turnLeft, Math.abs(f.turnRate) * dt);
            f.cruise += Math.sign(f.turnRate) * step;
            f.turnLeft -= step;
            moveK = 0.94;   // 拐弯时几乎不减速，弧线才舒展
            if (f.turnLeft <= 0) {
              f.nextTurn = LM.rand(FISH.turnEvery[0], FISH.turnEvery[1]);
              // 把巡航朝向折回 0 / π，避免长时间累加漂移
              f.cruise = Math.round(f.cruise / Math.PI) * Math.PI;
            }
          }

          // 俯视朝向 = 巡航朝向 + 左右缓摆 + 向各自游动带中线回正的轻修正
          const bandMid = (f.yTop + f.yBot) / 2;
          const bandHalf = Math.max(1, (f.yBot - f.yTop) / 2);
          const sway = f.wobble * Math.sin(t * f.wobbleSpeed + f.phase)
            + f.wobble * 0.38 * Math.sin(t * f.wobbleSpeed2 + f.phase * 1.7);
          const offset = LM.clamp((f.y - bandMid) / bandHalf, -1.25, 1.25);
          f.heading = f.cruise + sway - offset * 0.55;

          // 沿朝向推进（俯视：y 向下为正，sin 为正即向下游）
          f.x += Math.cos(f.heading) * f.speed * moveK * dt;
          f.y += Math.sin(f.heading) * f.speed * moveK * dt;
          // 硬边界兜底：整条鱼始终留在窗口内（不环绕、不瞬移出界）
          f.x = LM.clamp(f.x, f.xMin, f.xMax);
          f.y = LM.clamp(f.y, f.yTop, f.yBot);
        }

        f.c.position.set(f.x, f.y);
        f.c.rotation = still ? (f.dir > 0 ? 0 : Math.PI) : f.heading;

        // 摆尾：绕尾柄左右摆动；转身时摆得更急
        const swing = 0.40 + (f.turnLeft > 0 ? 0.22 : 0);
        f.tail.rotation = still ? 0 : swing * Math.sin(t * f.tailSpeed + f.phase);
        // 胸鳍：左右两片对称轻扇，比尾摆慢
        const finRot = still ? 0 : 0.16 * Math.sin(t * f.finSpeed + f.phase + 1.1);
        f.fins[0].rotation = finRot;
        f.fins[1].rotation = finRot;
      }
    }
  };
})();
