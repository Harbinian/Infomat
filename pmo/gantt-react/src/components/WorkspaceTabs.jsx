export default function WorkspaceTabs({ label, items, selected, onSelect, children }) {
  return (
    <div className="pmo-view-tabs ui-toolbar" role="group" aria-label={label}>
      {items.map(({ key, label: title }) => (
        <button
          key={key}
          type="button"
          className={selected === key ? 'ui-button active' : 'ui-button'}
          aria-pressed={selected === key}
          onClick={() => onSelect(key)}
        >
          {title}
        </button>
      ))}
      {children}
    </div>
  );
}
