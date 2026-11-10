"use client";

interface HeaderProps {
  joinCount: number;
  onWindow: () => void;
  onCte: () => void;
  onPaste: () => void;
  onLoadSchema: () => void;
  onLoadServer: () => void;
  onClear: () => void;
}

export default function Header({
  joinCount,
  onWindow,
  onCte,
  onPaste,
  onLoadSchema,
  onLoadServer,
  onClear,
}: HeaderProps) {
  return (
    <header>
      <h1>SQL Query Builder</h1>
      <span className="sub">drag · join · window · CTE · paste · edit</span>
      <div className="tools">
        <span className={"pill" + (joinCount ? " hot" : "")}>
          {joinCount ? `${joinCount} join${joinCount > 1 ? "s" : ""}` : "no joins"}
        </span>
        <button className="tbtn win" onClick={onWindow}>∑ Window</button>
        <button className="tbtn cte" onClick={onCte}>⊞ Save as CTE</button>
        <button className="tbtn paste" onClick={onPaste}>⎘ Paste SQL</button>
        <button className="tbtn" onClick={onLoadSchema}>⛁ Load schema (paste)</button>
        <button className="tbtn" onClick={onLoadServer}>🖧 Load from server</button>
        <button className="tbtn" onClick={onClear}>Clear</button>
      </div>
    </header>
  );
}
