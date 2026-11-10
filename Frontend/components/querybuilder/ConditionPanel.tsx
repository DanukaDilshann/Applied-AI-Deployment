"use client";

import type { Combinator, Condition, Group, Rule, ValueKind } from "../../lib/querybuilder/types";
import {
  OPERATORS,
  VALUE_KINDS,
  addToGroup,
  newGroup,
  newRule,
  opIsList,
  opIsRange,
  opNeedsValue,
  removeCondition,
  updateCondition,
  whereSQL,
} from "../../lib/querybuilder/conditions";

interface ConditionPanelProps {
  root: Group;
  columns: string[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onChange: (root: Group) => void;
}

export default function ConditionPanel({
  root,
  columns,
  collapsed,
  onToggleCollapsed,
  onChange,
}: ConditionPanelProps) {
  const preview = whereSQL(root);
  const ruleCount = countRules(root);

  const patch = (id: string, fn: (c: Condition) => Condition) =>
    onChange(updateCondition(root, id, fn) as Group);
  const remove = (id: string) => onChange(removeCondition(root, id));
  const addRule = (groupId: string) => onChange(addToGroup(root, groupId, newRule(columns[0] ?? "")));
  const addGroup = (groupId: string) => onChange(addToGroup(root, groupId, newGroup()));

  return (
    <section className={"cond-panel" + (collapsed ? " collapsed" : "")}>
      <div className="cond-head" onClick={onToggleCollapsed}>
        <span className="chev">{collapsed ? "▸" : "▾"}</span>
        <h2>WHERE conditions</h2>
        <span className="cond-count">{ruleCount ? `${ruleCount} rule${ruleCount > 1 ? "s" : ""}` : "none"}</span>
        {collapsed && preview && <code className="cond-peek">{preview.replace(/\s+/g, " ").slice(0, 80)}</code>}
      </div>

      {!collapsed && (
        <div className="cond-body">
          {!columns.length && (
            <div className="cond-empty">Add tables to the canvas first — conditions use their columns.</div>
          )}
          <GroupView
            group={root}
            columns={columns}
            isRoot
            onPatch={patch}
            onRemove={remove}
            onAddRule={addRule}
            onAddGroup={addGroup}
          />
        </div>
      )}
    </section>
  );
}

function countRules(c: Condition): number {
  if (c.kind === "rule") return 1;
  return c.children.reduce((n, ch) => n + countRules(ch), 0);
}

/* --------------------------------- Group --------------------------------- */

interface GroupViewProps {
  group: Group;
  columns: string[];
  isRoot?: boolean;
  onPatch: (id: string, fn: (c: Condition) => Condition) => void;
  onRemove: (id: string) => void;
  onAddRule: (groupId: string) => void;
  onAddGroup: (groupId: string) => void;
}

function GroupView({ group, columns, isRoot, onPatch, onRemove, onAddRule, onAddGroup }: GroupViewProps) {
  const setComb = (combinator: Combinator) =>
    onPatch(group.id, (c) => ({ ...(c as Group), combinator }));

  return (
    <div className={"cgroup" + (isRoot ? " root" : "")}>
      <div className="cgroup-bar">
        <div className="comb-toggle" role="group" aria-label="combinator">
          <button
            className={group.combinator === "AND" ? "on" : ""}
            onClick={() => setComb("AND")}
          >
            AND
          </button>
          <button
            className={group.combinator === "OR" ? "on" : ""}
            onClick={() => setComb("OR")}
          >
            OR
          </button>
        </div>
        <button className="cbtn" onClick={() => onAddRule(group.id)}>+ Rule</button>
        <button className="cbtn" onClick={() => onAddGroup(group.id)}>+ Group</button>
        {!isRoot && (
          <button className="cbtn del" title="Delete group" onClick={() => onRemove(group.id)}>
            ✕
          </button>
        )}
      </div>

      <div className="cgroup-children">
        {group.children.length === 0 && <div className="cond-empty small">empty — add a rule</div>}
        {group.children.map((child) =>
          child.kind === "group" ? (
            <GroupView
              key={child.id}
              group={child}
              columns={columns}
              onPatch={onPatch}
              onRemove={onRemove}
              onAddRule={onAddRule}
              onAddGroup={onAddGroup}
            />
          ) : (
            <RuleView
              key={child.id}
              rule={child}
              columns={columns}
              onPatch={onPatch}
              onRemove={onRemove}
            />
          ),
        )}
      </div>
    </div>
  );
}

/* ---------------------------------- Rule ---------------------------------- */

interface RuleViewProps {
  rule: Rule;
  columns: string[];
  onPatch: (id: string, fn: (c: Condition) => Condition) => void;
  onRemove: (id: string) => void;
}

function RuleView({ rule, columns, onPatch, onRemove }: RuleViewProps) {
  const set = (fields: Partial<Rule>) =>
    onPatch(rule.id, (c) => ({ ...(c as Rule), ...fields }));

  const needsValue = opNeedsValue(rule.op);
  const isRange = opIsRange(rule.op);
  const isList = opIsList(rule.op);

  // A value editor that switches between a column dropdown and a text input.
  const valueField = (which: "value" | "value2", placeholder: string) => {
    if (rule.valueKind === "column") {
      return (
        <select
          className="cfield"
          value={rule[which] ?? ""}
          onChange={(e) => set({ [which]: e.target.value } as Partial<Rule>)}
        >
          <option value="">(column)</option>
          {columns.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      );
    }
    return (
      <input
        className="cfield"
        placeholder={placeholder}
        value={rule[which] ?? ""}
        onChange={(e) => set({ [which]: e.target.value } as Partial<Rule>)}
      />
    );
  };

  return (
    <div className="crow">
      <select
        className="cfield col"
        value={rule.left}
        onChange={(e) => set({ left: e.target.value })}
      >
        {!columns.includes(rule.left) && <option value={rule.left}>{rule.left || "(column)"}</option>}
        {columns.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>

      <select className="cfield op" value={rule.op} onChange={(e) => set({ op: e.target.value })}>
        {OPERATORS.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>

      {needsValue && (
        <select
          className="cfield kind"
          title="value type"
          value={rule.valueKind}
          onChange={(e) => set({ valueKind: e.target.value as ValueKind })}
        >
          {VALUE_KINDS.map((k) => (
            <option key={k.value} value={k.value} title={k.title}>
              {k.label}
            </option>
          ))}
        </select>
      )}

      {needsValue && isList && valueField("value", "a, b, c")}
      {needsValue && isRange && (
        <>
          {valueField("value", "low")}
          <span className="cand">and</span>
          {valueField("value2", "high")}
        </>
      )}
      {needsValue && !isList && !isRange && valueField("value", "value")}

      <button className="cbtn del" title="Delete rule" onClick={() => onRemove(rule.id)}>
        ✕
      </button>
    </div>
  );
}
