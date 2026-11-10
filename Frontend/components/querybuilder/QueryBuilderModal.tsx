"use client";

import { useState } from "react";
import QueryBuilder from "./QueryBuilder";
import "./querybuilder.css";
import "./qb-modal.css";

const PLACEHOLDER_PREFIX = "-- drag tables";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Called with the built SQL when the user clicks "Insert into SQL field". */
  onInsert: (sql: string) => void;
  dbType?: string;
  tenant?: string;
}

export default function QueryBuilderModal({ open, onClose, onInsert, dbType, tenant }: Props) {
  const [sql, setSql] = useState("");
  if (!open) return null;

  const insert = () => {
    const out = sql.trim().startsWith(PLACEHOLDER_PREFIX) ? "" : sql;
    onInsert(out);
    onClose();
  };

  return (
    <div
      className="qb-modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="qb-modal" role="dialog" aria-label="Visual SQL Query Builder">
        <div className="qb-modal-bar">
          <strong>Visual SQL Query Builder</strong>
          <span className="qb-modal-hint">build a query, then insert it into the SQL field</span>
          <div className="qb-modal-actions">
            <button className="qb-insert" onClick={insert}>
              Insert into SQL field →
            </button>
            <button className="qb-close" onClick={onClose}>
              ✕ Close
            </button>
          </div>
        </div>
        <div className="qb-modal-body">
          <QueryBuilder onSqlChange={setSql} initialDbType={dbType} initialTenant={tenant} />
        </div>
      </div>
    </div>
  );
}
