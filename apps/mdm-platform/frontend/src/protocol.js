import '../../shared/browserProtocol.js';
export const protocol = globalThis.MdmProtocol;
export const pages = Object.freeze(Object.fromEntries(protocol.pages.map(page=>[page.href,page.title])));
export const navigation = Object.freeze(protocol.pages.filter(page=>page.navigation!==null).sort((a,b)=>a.navigation-b.navigation));
// Parent groups in business-flow order; each group carries its ordered child pages.
export const navigationGroups = Object.freeze(protocol.navigationGroups.map(group=>Object.freeze({
  ...group,
  items: Object.freeze(navigation.filter(page=>page.group===group.code))
})));

export function canVisit(page, me, setup) {
  if (['catalog','standards','quality'].includes(page)) return me.canRecognizeObjects || me.canRecordRegistry;
  if (page === 'inventory') return me.canConfirmInventory || setup?.canRegisterMapping || setup?.canMaintainRules;
  if (page === 'accounts') return me.canManageAccounts || me.canGrantCategories;
  if (page === 'directory-access') return me.canGrantDirectoryAccess;
  return ['workbench','editions','permissions','password'].includes(page);
}
