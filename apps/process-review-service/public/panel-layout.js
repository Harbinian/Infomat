// Panel preferences belong to this page session and never write review state.
export function mountPanelLayout({captureViewport,restoreViewport}={}){
  const shell=document.querySelector('.app-shell'),sidebar=document.querySelector('.sidebar');
  sidebar.id='navigation-sidebar';
  let navigationCollapsed=false,detailsCollapsed=false;
  const navigation=document.createElement('button');navigation.id='navigation-toggle';navigation.type='button';navigation.className='button small';navigation.setAttribute('aria-controls',sidebar.id);
  document.querySelector('.topbar > div').prepend(navigation);
  function updateNavigation(){
    shell.classList.toggle('navigation-collapsed',navigationCollapsed);
    navigation.textContent=navigationCollapsed?'展开左栏':'收起左栏';navigation.setAttribute('aria-expanded',String(!navigationCollapsed));
    for(const button of sidebar.querySelectorAll('.nav-button')){
      const label=button.textContent.replace(button.querySelector('.nav-symbol')?.textContent||'','').trim();
      button.title=label;button.setAttribute('aria-label',label);
    }
  }
  function updateDetails(){
    const layout=document.querySelector('.walk-layout'),panel=layout?.querySelector('.details-panel');
    if(!panel)return;
    panel.id='walk-details-panel';panel.hidden=detailsCollapsed;layout.classList.toggle('details-collapsed',detailsCollapsed);
    let toggle=layout.querySelector('[data-panel-toggle="details"]');
    if(!toggle){toggle=document.createElement('button');toggle.type='button';toggle.className='button small';toggle.dataset.panelToggle='details';toggle.setAttribute('aria-controls',panel.id);layout.querySelector('.graph-actions').append(toggle);toggle.addEventListener('click',()=>change(()=>{detailsCollapsed=!detailsCollapsed;}));}
    toggle.textContent=detailsCollapsed?'展开右栏':'收起右栏';toggle.setAttribute('aria-expanded',String(!detailsCollapsed));
  }
  function sync(){updateNavigation();updateDetails();}
  function change(update){const viewport=captureViewport?.();update();sync();requestAnimationFrame(()=>restoreViewport?.(viewport));}
  navigation.addEventListener('click',()=>change(()=>{navigationCollapsed=!navigationCollapsed;}));
  sync();return {sync};
}
