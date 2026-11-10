"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import QueryBuilder from "../../components/querybuilder/QueryBuilder";
import "../../components/querybuilder/querybuilder.css";
import "../../components/querybuilder/qb-modal.css";

const PLACEHOLDER_PREFIX = "-- drag tables";

/**
 * Full-page visual query builder, reachable from the main report page.
 * "Use this query in report" stashes the SQL in sessionStorage and navigates
 * back to "/", where the report page picks it up into its SQL field.
 */
export default function QueryBuilderPage() {
  const [sql, setSql] = useState("");
  const router = useRouter();

  const useInReport = () => {
    const out = sql.trim().startsWith(PLACEHOLDER_PREFIX) ? "" : sql;
    try {
      sessionStorage.setItem("qb_sql", out);
    } catch {
      /* ignore */
    }
    router.push("/");
  };

  return (
    <div className="qbpage">
      <div className="qbpage-bar">
        <Link href="/" className="qb-close">
          ← Back to report
        </Link>
        <strong>Visual SQL Query Builder</strong>
        <span className="qb-modal-hint">build a query, then send it to the report&apos;s SQL field</span>
        <button className="qb-insert" onClick={useInReport}>
          Use this query in report →
        </button>
      </div>
      <div className="qbpage-body">
        <QueryBuilder onSqlChange={setSql} />
      </div>
    </div>
  );
}
