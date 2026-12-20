/* 粒子共用范围框，不读正式动效资源。 */
const ParticleLayer = (() => {
  const directions = Object.freeze({up:[0,-1], ne:[1,-1], right:[1,0], se:[1,1],
    down:[0,1], sw:[-1,1], left:[-1,0], nw:[-1,-1]});
  const labels=Object.freeze({none:'未设置', glow:'背景斑点光晕', lantern:'红黄孔明灯', shimmer:'粒子光耀',rim:'线光晕（红金）'});
  const valid = l => Object.hasOwn(labels,l.effect) && Object.hasOwn(directions,l.wind) &&
    [l.x,l.y,l.w,l.h].every(Number.isFinite) &&
    l.w>=.005 && l.h>=.005 && l.w<=1 && l.h<=1;

  function lantern(doc, red) {
    const c=doc.createElement('canvas'); c.width=48; c.height=64;
    const g=c.getContext('2d');
    const paper=g.createLinearGradient(0,5,0,53);
    paper.addColorStop(0,red?'#ad3830':'#d88834');
    paper.addColorStop(.55,red?'#f87742':'#ffc75f'); paper.addColorStop(1,'#fff2ac');
    g.fillStyle=paper; g.beginPath(); g.moveTo(6,12);
    g.bezierCurveTo(5,2,42,2,42,12); g.bezierCurveTo(43,25,36,44,32,52);
    g.quadraticCurveTo(24,57,16,52); g.bezierCurveTo(12,44,5,25,6,12); g.fill();
    g.strokeStyle='#fff2ab75'; g.lineWidth=1.4; g.beginPath(); g.moveTo(16,9);
    g.quadraticCurveTo(15,31,20,50); g.stroke();
    g.fillStyle='#a65a2f'; g.beginPath(); g.ellipse(24,52,8,2.6,0,0,Math.PI*2); g.fill();
    g.fillStyle='#fff4b5'; g.beginPath(); g.ellipse(24,50,2,4,0,0,Math.PI*2); g.fill();
    return c;
  }

  function shimmer(field,l,play,rand,{layers,width,height}) {
    const doc=field.ownerDocument, paths=[], W=l.w*width,H=l.h*height;
    for(const layer of layers) {
      if(layer.vis===false || layer.visible===false || layer.motion?.type!=='ribbon' ||
          !LayerMotion.validRig(layer.motion.rig)) continue;
      const [sw,sh]=layer.src_size || [layer.sw,layer.sh];
      if(!(sw>0 && sh>0)) continue;
      const w=layer.w*width, h=w*sh/sw;
      // 骨线形状映射到粒子框内，框的平移由外层负责。
      paths.push(layer.motion.rig.bone.map(([u,v])=>[(layer.x+u*w/width)*W,(layer.y+v*h/height)*H]));
    }
    if(!paths.length) paths.push(Array.from({length:25},(_,i)=>[W*i/24,H*(.5+.1*Math.sin(i/4))]));
    const [dx,dy]=directions[l.wind];
    const moving=play&&!doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
    paths.forEach(points=>{
      // 按弧长撒点，避免手绘点密集处堆成一团。
      const distances=[0];
      for(let j=1;j<points.length;j++) distances.push(distances[j-1]+Math.hypot(
        points[j][0]-points[j-1][0],points[j][1]-points[j-1][1]));
      const length=distances.at(-1);
      if(!length) return;
      const count=76;
      for(let i=0;i<count;i++) {
        const u=(i+rand())/count, d=u*length;
        const j=Math.max(1,distances.findIndex(v=>v>d)), a=points[j-1],b=points[j];
        const t=(d-distances[j-1])/(distances[j]-distances[j-1]), spread=(rand()-.5)*22;
        const x=a[0]+(b[0]-a[0])*t, y=a[1]+(b[1]-a[1])*t+spread;
        const n=doc.createElement('i'), r=1.2+rand()*2.2, drift=4+rand()*9;
        n.style.cssText=`position:absolute;left:${100*x/W}%;top:${100*y/H}%;width:${r}px;height:${r}px;border-radius:50%;background:#fff1b6;box-shadow:0 0 ${r*1.7}px #ffb64d`;
        field.append(n);
        const period=4500, phase=((x*dx+y*dy)/Math.max(1,Math.hypot(W,H))+.12*rand()+2)%1;
        const poses=[0,.25,.5,.75,1].map(k=>({opacity:[0,.28,1,.18,0][Math.round(4*k)],
          transform:`translate(${dx*(k-.5)*drift}px,${dy*(k-.5)*drift+2*Math.sin(2*Math.PI*k)}px) scale(${.64+.36*Math.sin(Math.PI*k)})`}));
        n.style.opacity=.15+.78*Math.pow(Math.sin(Math.PI*phase),4);
        if(moving) n.animate(poses,{duration:period,delay:-(1-phase)*period,iterations:Infinity});
      }
    });
  }
  function lineGlow(field,l,play,{width,height},ribbon=null) {
    const win=field.ownerDocument.defaultView, W=l.w*width,H=l.h*height;
    const dpi=Math.min(2,win.devicePixelRatio||1)/2, lines=[], sin=Math.sin;
    let pad=0;
    const [wx,wy]=directions[l.wind], norm=Math.hypot(wx,wy);
    const project=([x,y])=>(x*wx+y*wy)/norm;
    if(ribbon){
      const layer=ribbon;
      const rig=layer.motion?.rig;
      if(!LayerMotion.validRig(rig)) return;
      const [sw,sh]=layer.src_size||[layer.sw,layer.sh]; if(!(sw>0&&sh>0)) return;
      const w=width*layer.w,h=w*sh/sw;
      const refined=LayerMotion.refineRig(rig,h/w);
      const point=([u,v])=>[(layer.x-l.x)*width+u*w,(layer.y-l.y)*height+v*h];
      const bone=refined.bone.map(point), anchor=bone[0], seg=[];
      let total=0;
      for(let i=1;i<bone.length;i++){
        const [x,y]=bone[i-1],dx=bone[i][0]-x,dy=bone[i][1]-y,len=Math.hypot(dx,dy);
        if(len){seg.push({x,y,dx,dy,len,start:total});total+=len;}
      }
      if(!total) return;
      // 用相邻单位切线的平分线求法向；只绘制偏移轨迹，骨线和轮廓不入画。
      const offset=Math.min(26*w/672,total*.12), amplitude=Math.min(.014*w,.055*h)*1.76;
      const track=Array.from({length:seg.length+1},(_,i)=>{
        const s=seg[Math.max(0,i-1)], q=seg[Math.min(i,seg.length-1)];
        let tx=s.dx/s.len+q.dx/q.len,ty=s.dy/s.len+q.dy/q.len;
        if(Math.hypot(tx,ty)<1e-5){tx=q.dx/q.len;ty=q.dy/q.len;}
        const norm=Math.hypot(tx,ty),nx=-ty/norm,ny=tx/norm;
        const a=i<seg.length?q.start/total:1,amp=amplitude*sin(a*Math.PI/2);
        const x=i<seg.length?q.x:s.x+s.dx,y=i<seg.length?q.y:s.y+s.dy;
        return [x+nx*offset,y+ny*offset,-nx*amp,-ny*amp,a*a*(3-2*a)];
      });
      // 给偏移、风摆和模糊留出绘制空间，骨线仍用原图层坐标。
      pad=Math.ceil((offset+amplitude)*1.012+.012*Math.hypot(w,h)+offset*.38+12/dpi);
      lines.push({track,anchor,offset,clock:LayerMotion.ribbonClock(layer.id)});
    } else {
      // 固定三次贝塞尔：四个控制点随范围框缩放，时间只影响亮度与光峰位置。
      const path=Array.from({length:65},(_,i)=>{
        const t=i/64,s=1-t;
        return [W*(.02*s**3+3*.32*s*s*t+3*.68*s*t*t+.98*t**3),
          H*(.62*s**3+3*.08*s*s*t+3*.92*s*t*t+.38*t**3),0,0,0];
      });
      lines.push({track:path,offset:26,anchor:path[0],clock:()=>({body:0,tail:0,scale:1})});
    }
    const c=field.ownerDocument.createElement('canvas'), spanW=W+2*pad, spanH=H+2*pad;
    c.width=Math.max(1,Math.ceil(spanW*dpi)); c.height=Math.max(1,Math.ceil(spanH*dpi));
    c.style.cssText='width:100%;height:100%;mix-blend-mode:plus-lighter';
    if(pad) Object.assign(c.style,{position:'absolute',left:`${-100*pad/W}%`,top:`${-100*pad/H}%`,
      width:`${100*spanW/W}%`,height:`${100*spanH/H}%`});
    field.append(c);
    const g=c.getContext('2d'), sx=c.width/spanW, sy=c.height/spanH;
    // 用图层 ID 固定速度和起点，不受预览重开或图层排序影响。
    let seed=2166136261;
    for(const ch of (ribbon?.id ?? l.id)) seed=Math.imul(seed^ch.codePointAt(0),16777619);
    const period=6.8+4.6*(seed&65535)/65535, phase=(seed>>>16)/65536;
    const reach=.31;
    const rgba=(rgb,a)=>`rgba(${rgb},${a})`;
    function draw(ms){
      const t=ms/1000;
      g.setTransform(sx,0,0,sy,pad*sx,pad*sy);
      g.clearRect(-pad,-pad,spanW,spanH); g.globalCompositeOperation='lighter';
      lines.forEach(({track,offset,anchor,clock})=>{
        const {body,tail,scale}=play?clock(ms):{body:0,tail:0,scale:1};
        const warp=([x,y,nx,ny,k])=>{
          const a=body+(tail-body)*k;
          return [anchor[0]+(x+nx*a-anchor[0])*scale,anchor[1]+(y+ny*a-anchor[1])*scale];
        };
        const spine=track.map(warp), coords=spine.map(project), lo=Math.min(...coords),span=Math.max(1,Math.max(...coords)-lo);
        const gradient=(start,end)=>g.createLinearGradient(wx*start/norm,wy*start/norm,wx*end/norm,wy*end/norm);
        const time=t/period+phase, center=-reach+(time%1)*(1+2*reach);
        const pulse=2*Math.PI*time;
        function fade(alpha,jit){
          const grad=gradient(lo-2*reach*span,lo+(1+2*reach)*span),v=alpha*(.88+.12*jit);
          for(const [d,rgb,a] of [[-reach,'255,128,43',0],[-.22,'255,186,84',.58],[-.145,'255,232,169',1],
            [.145,'255,232,169',1],[.22,'255,186,84',.58],[reach,'255,128,43',0]])
            grad.addColorStop((center+d+2*reach)/(1+4*reach),rgba(rgb,a*v));
          return grad;
        }
        function under(rgb,alpha){
          const grad=gradient(lo,lo+span);
          for(const [u,a] of [[0,0],[.07,.78],[.23,1],[.77,1],[.93,.78],[1,0]]) grad.addColorStop(u,rgba(rgb,alpha*a));
          return grad;
        }
        const core=new Path2D();core.moveTo(...spine[0]);spine.slice(1).forEach(p=>core.lineTo(...p));
        function band(k){
          const p=new Path2D(),lower=[];
          spine.forEach(([x,y],i)=>{
            const u=i/(spine.length-1), hw=k*Math.min(offset*.38,.8+14*sin(Math.PI*u)**1.4)*(.82+.18*sin(u*6.4-t*1.35));
            const a=spine[Math.max(0,i-1)],b=spine[Math.min(spine.length-1,i+1)],dx=b[0]-a[0],dy=b[1]-a[1],n=Math.hypot(dx,dy)||1;
            p[i?'lineTo':'moveTo'](x-dy/n*hw,y+dx/n*hw); lower.push([x+dy/n*hw,y-dx/n*hw]);
          });lower.reverse().forEach(v=>p.lineTo(...v));p.closePath();return p;
        }
        g.filter='blur(2.6px)';const wide=band(1);
        g.fillStyle=under('255,118,34',.48);g.fill(wide);g.fillStyle=fade(.52,.5+.5*sin(pulse*2));g.fill(wide);
        g.fillStyle=fade(.66,.5+.5*sin(pulse*2+.4));g.fill(band(.42));
        g.lineCap=g.lineJoin='round';g.filter='blur(1.2px)';
        g.strokeStyle=under('255,155,52',.75);g.lineWidth=3.4;g.stroke(core);
        g.strokeStyle=fade(.78,.5+.5*sin(pulse*3));g.lineWidth=3.6;g.stroke(core);
        g.filter='blur(.45px)';g.strokeStyle=under('255,193,88',.9);g.lineWidth=1.8;g.stroke(core);
        g.strokeStyle=fade(.92,.5+.5*sin(pulse*3+.7));g.stroke(core);g.filter='none';
      });
    }
    draw(0);
    if(play&&!win.matchMedia('(prefers-reduced-motion: reduce)').matches){
      function frame(ms){if(!field.isConnected||win.closed)return;draw(ms);win.requestAnimationFrame(frame);}
      win.requestAnimationFrame(frame);
    }
  }
  function mount(host,l,play,scene) {
    if(l.effect==='none') return;
    const doc=host.ownerDocument, win=doc.defaultView, lights=l.effect==='glow';
    const field=doc.createElement('div');
    field.style.cssText='position:absolute;inset:0;overflow:hidden;container-type:size;pointer-events:none';
    field.setAttribute('aria-hidden','true'); host.append(field);
    let seed=73;
    for(const ch of l.id) seed=Math.imul(seed^ch.codePointAt(0),16777619);
    const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
    if(l.effect==='shimmer') { shimmer(field,l,play,rand,scene); return; }
    if(l.effect==='rim') { lineGlow(field,l,play,scene); return; }
    const [dx,dy]=directions[l.wind], count=lights?7:6;
    for(let i=0;i<count;i++) {
      const red=i%2===1, sprite=lights?doc.createElement('div'):lantern(doc,red);
      const size=lights?9+rand()*23:9+rand()*10, lane=(i+rand())/count;
      const phase=(i*.618+rand()*.17)%1, duration=(lights?28:16)+rand()*13;
      sprite.style.cssText=`position:absolute;left:0;top:0;width:${size}px;`;
      if(lights) {
        sprite.style.height=`${size}px`;
        sprite.style.background=`radial-gradient(closest-side,rgba(255,213,135,.55),rgba(255,179,91,.27) 52%,transparent)`;
      }
      field.append(sprite);
      const pose=u=>{
        const sway=Math.sin(2*Math.PI*u+phase*6), along=u*1.14-.57;
        const x=.5+dx*along+(dx===0?lane-.5:dy!==0?(lane-.5)*.78:0)-dy*.025*sway;
        const y=.5+dy*along+(dy===0?lane-.5:dx!==0?-(lane-.5)*.78*dx*dy:0)+dx*.025*sway;
        return {transform:`translate(${100*x}cqw,${100*y}cqh) translate(-50%,-50%) rotate(${lights?0:10*sway}deg)`,
          opacity:Math.sin(Math.PI*u)*(lights?.62:.87)};
      };
      Object.assign(sprite.style,pose(phase));
      if(play&&!win.matchMedia('(prefers-reduced-motion: reduce)').matches)
        sprite.animate(Array.from({length:33},(_,k)=>pose(k/32)),{
          duration:duration*1000,delay:-phase*duration*1000,iterations:Infinity,easing:'linear'});
    }
  }
  function ribbonGlow(host,layer,play,width,height){
    const field=host.ownerDocument.createElement('div');
    field.style.cssText='position:absolute;inset:0;pointer-events:none';
    host.append(field);
    lineGlow(field,{x:0,y:0,w:1,h:1,wind:'right'},play,{width,height},
      {...layer,x:0,y:0,w:1});
  }
  return {valid,mount,ribbonGlow,labels,limit:15};
})();
