import {removalFor} from './batch-versions.js';
export const isCurrentMaterial=(state,id)=>!removalFor(state,id)&&(!state.reviewRound||state.reviewRound.materialIds.includes(id));
export const scopedMaterials=(state,scope='current')=>state.materials.filter(item=>!item.batchVersion&&(scope==='history'?!isCurrentMaterial(state,item.id):isCurrentMaterial(state,item.id)));
export const materialSource=item=>item.batchVersion?.fileName||item.currentSource?.relativePath||item.sourcePath;
