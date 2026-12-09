import fs from "node:fs";
import assert from "node:assert/strict";
import {winEventListInput,winEventDetailInput,parseWindowsEventJson,mapWindowsEvent,classifyWindowsEventFailure} from "../dist/tool/infrastructure-windows-eventlog.js";
assert.equal(winEventListInput.parse({targetId:"local"}).limit,30);
assert.throws(()=>winEventListInput.parse({targetId:"local",minutes:61}));
assert.equal(winEventDetailInput.parse({targetId:"local",cursor:"System:1234"}).cursor,"System:1234");
assert.throws(()=>winEventDetailInput.parse({targetId:"local",cursor:"Application:1234"}));
assert.throws(()=>winEventDetailInput.parse({targetId:"local",cursor:"System:1'; id"}));
const raw='{"RecordId":1234,"ProviderName":"Service Control Manager","Id":7036,"Level":4,"Message":"password=secret"}';
const rows=parseWindowsEventJson(raw);
assert.equal(rows?.length,1);
const result=mapWindowsEvent(rows[0]);
assert.equal(result.cursor,"System:1234");
assert.equal(result.unit,"Service Control Manager");
assert.equal(JSON.stringify(result).includes("secret"),false);
assert.equal(mapWindowsEvent({RecordId:0}),null);
assert.equal(parseWindowsEventJson("malformed"),null);
const source=fs.readFileSync(new URL("../src/tool/infrastructure-windows-eventlog.ts",import.meta.url),"utf8");
assert.ok(source.includes("FilterXPath '*[System[EventRecordID="));
assert.equal(source.includes("-MaxEvents 10000"),false);
assert.equal(classifyWindowsEventFailure("NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand"),"no_data");
assert.equal(classifyWindowsEventFailure("No events were found that match the specified selection criteria."),"no_data");
assert.equal(classifyWindowsEventFailure("Access is denied"),"unavailable");
assert.equal(classifyWindowsEventFailure("There is not an event log on the localhost computer that matches System"),"unavailable");
assert.equal(mapWindowsEvent({RecordId:"invalid"}),null);
assert.ok(source.includes('q.rows.length>0 && records.length===0'));
assert.ok(source.includes('event provider returned invalid record identifiers'));
console.log("Windows Event Log metadata exact selector empty-result and invalid-record contracts: PASS");

const standardLevels = ["LogAlways","Critical","Error","Warning","Informational","Verbose"];
for (const [level, name] of [...standardLevels.entries(), [16,null], [-1,null], [2.5,null], ["2",null], [null,null], [undefined,null]]) {
  const normalized = mapWindowsEvent({ RecordId: 5, Level: level, Message: "must not be returned" });
  assert.equal(normalized.severity, name);
  assert.equal(normalized.priority, null);
  assert.equal(Object.hasOwn(normalized, "Message"), false);
}
console.log("WINDOWS_EVENT_SEVERITY_REGRESSION_PASS");
