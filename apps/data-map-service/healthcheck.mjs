const origin='http://127.0.0.1:'+process.env.DATA_MAP_PORT;
const [health,search]=await Promise.all(['/healthz','/api/atlas/search?q=node%3Amcls'].map(async route=>{
  const response=await fetch(origin+route,{signal:AbortSignal.timeout(5500)});
  if(!response.ok) throw new Error('地图入口不可用');
  return response.json();
}));
if(health.status!=='ok'||health.service!=='infomat-data-map'||health.default_view!=='desktop_atlas'||
    !Array.isArray(search.items)||!search.items.some(item=>item.id==='node:mcls')) throw new Error('地图快照或检索无效');

const homepage=await fetch(origin+'/',{signal:AbortSignal.timeout(5500)});
if(process.env.DATA_MAP_MES_PROCESS_PATH && !health.mesProcess?.atlasCoupled) throw new Error('MES 业务流快照未装载');
if(!homepage.ok||!Buffer.from(await homepage.arrayBuffer()).subarray(0,65536).includes(Buffer.from('用友、勤哲与KFU'))) throw new Error('地图首页门户契约无效');
