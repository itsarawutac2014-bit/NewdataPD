<?php
$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';
$sheetName = 'ข้อมูลเครื่อง YUELI';

function gvizQuery($sheet, $tq) {
    global $sheetId;
    $url = "https://docs.google.com/spreadsheets/d/$sheetId/gviz/tq?tqx=out:json&sheet=" . urlencode($sheet) . "&tq=" . urlencode($tq);
    $ctx = stream_context_create(['http' => ['timeout' => 30]]);
    $res = @file_get_contents($url, false, $ctx);
    if (!$res) return null;
    if (preg_match('/google\.visualization\.Query\.setResponse\((.*)\);/s', $res, $m)) {
        return json_decode($m[1], true);
    }
    return null;
}

// Check how many rows group by year(AF), month(AF), day(AF), B, F for PDR, PDW, PDS
$start = microtime(true);
$types = ['PDR', 'PDW', 'PDS', 'PDF'];
$results = [];

foreach ($types as $t) {
    $tq = "select year(AF), month(AF), day(AF), B, F, count(A), sum(AM), sum(AO) where A is not null and E starts with '$t' group by year(AF), month(AF), day(AF), B, F";
    $res = gvizQuery($sheetName, $tq);
    $cnt = count($res['table']['rows'] ?? []);
    echo "$t: $cnt grouped rows in " . round(microtime(true) - $start, 2) . "s\n";
    $results[$t] = $res['table']['rows'] ?? [];
}
// Other
$tqOther = "select year(AF), month(AF), day(AF), B, F, count(A), sum(AM), sum(AO) where A is not null and not E starts with 'PDR' and not E starts with 'PDW' and not E starts with 'PDS' and not E starts with 'PDF' group by year(AF), month(AF), day(AF), B, F";
$resOther = gvizQuery($sheetName, $tqOther);
$cntOther = count($resOther['table']['rows'] ?? []);
echo "OTHER: $cntOther grouped rows in " . round(microtime(true) - $start, 2) . "s\n";
