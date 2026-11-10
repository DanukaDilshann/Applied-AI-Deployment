# Excel → RDL Designer (front end)

A single-file web UI for the Excel-to-RDL Azure Function. No build step, no dependencies —
just `index.html`. It talks to the Function over HTTP (the two `InputType` operations) and
never stores or sends your data anywhere else.

## Run

Open `index.html` directly in a browser, or serve the folder:

```bash
# from d:\ExcelToRDL\FrontEnd
python -m http.server 5500      # then open http://localhost:5500
```

Opening the file directly (`file://…`) also works because the Function returns permissive CORS.

## Configure (⚙ Settings)

| Field | What it is |
|---|---|
| **Function URL** | The HTTP-trigger endpoint, e.g. `http://localhost:7071/api/http_trigger` locally, or `https://<app>.azurewebsites.net/api/http_trigger` in Azure. |
| **Functions key** | Only if the function is key-protected — sent as the `x-functions-key` header. The deployed function uses `AuthLevel.ANONYMOUS`, so this is usually blank. |
| **User Id / Tenant Code** | Sent in the request envelope; Tenant Code resolves which tenant database the SQL runs against. |
| **Database** | `CORE` or `PAYROLL` — picks the target server/database. |

Settings and theme are remembered in `localStorage`.

## The flow (mirrors the backend exactly)

1. **Source** — upload the Excel/CSV layout and paste the SQL query.
   → calls **`GetExcelAndSql`**, which parses the workbook into a *sketch* and runs the query
   (every `@parameter` bound to NULL, never committed) to discover its columns.
2. **Map fields** — click a cell in the rendered layout, then a field, to bind it.
   `⚡ Auto-map` matches column-name captions to fields automatically. Bound cells become the
   repeating **Details** band. Optional **Matrix** (crosstab) and **Header/Footer** boxes live here.
3. **Generate** — calls **`GenerateRdl`** with the sketch, bindings, query, fields, matrix and
   header/footer items, then shows and downloads the finished `.rdl`.

## Request shapes it sends

```jsonc
// Step 1
{ "InputType":"GetExcelAndSql", "UserId":"…", "TenantCode":"…", "DBType":"CORE",
  "UserInput": { "ExcelBase64":"…", "FileName":"report.xlsx", "Query":"SELECT …" } }

// Step 2
{ "InputType":"GenerateRdl", "UserId":"…", "TenantCode":"…", "DBType":"CORE",
  "UserInput": {
    "Sketch": { … },                       // returned by step 1
    "Bindings": { "2_0":"EmployeeId", … },  // "row_col": "FieldName"
    "Query":"SELECT …",
    "Fields":["EmployeeId", …],
    "Matrix": null,                         // or { enabled, rowGroupCol, colGroupCol, dataCol }
    "Header": [], "Footer": []              // [{ id, text, align, col }]
  } }
```

## Dropping it into the Next.js front end later

All logic lives in the one `<script>` block in `index.html`, keyed off DOM ids. To port it,
move the markup into a component and the functions into a hook; the `apiCall(inputType, userInput)`
helper is the only thing that touches the network.
