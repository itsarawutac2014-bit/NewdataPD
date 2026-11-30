<?php
$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';
$sheetName = 'ข้อมูลเครื่อง YUELI';

function gvizQuery($sheet, $tq) {
    global $sheetId;
    $url = "https://docs.google.com/spreadsheets/d/$sheetId/gviz/tq?tqx=out:json&sheet=" . urlencode($sheet) . "&tq=" . urlencode($tq);
    $ctx = stream_context_create(['http' => ['timeout' => 20]]);
    $res = @file_get_contents($url, false, $ctx);
    if (!$res) return null;
    if (preg_match('/google\.visualization\.Query\.setResponse\((.*)\);/s', $res, $m)) {
        return json_decode($m[1], true);
    }
    return null;
}

// Check where E starts with PDR, PDW, PDS, etc.
$prefixes = ['PDR', 'PDW', 'PDS', 'PDF', 'OTHER'];
foreach (['PDR', 'PDW', 'PDS', 'PDF'] as $pfx) {
    $tq = "select count(A), sum(AM), sum(AO) where E starts with '$pfx'";
    $res = gvizQuery($sheetName, $tq);
    $row = $res['table']['rows'][0]['c'] ?? [];
    echo "$pfx: orders=" . ($row[0]['v'] ?? 0) . ", weight=" . ($row[1]['v'] ?? 0) . ", meters=" . ($row[2]['v'] ?? 0) . "\n";
}

// Also check if any order does NOT start with PDR or PDW or PDS
$tqOther = "select E, count(A) where not E starts with 'PDR' and not E starts with 'PDW' and not E starts with 'PDS' and A is not null group by E limit 20";
$resOther = gvizQuery($sheetName, $tqOther);
echo "Other prefixes:\n";
if ($resOther && isset($resOther['table']['rows'])) {
    foreach ($resOther['table']['rows'] as $r) {
        echo ($r['c'][0]['v'] ?? '') . " (count: " . ($r['c'][1]['v'] ?? 0) . ")\n";
    }
}
