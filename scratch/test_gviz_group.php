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

$test = gvizQuery($sheetName, "select year(AF), month(AF), day(AF), B, F, count(A), sum(AM), sum(AO) where A is not null and E starts with 'PDR' group by year(AF), month(AF), day(AF), B, F");
echo "PDR grouped rows: " . count($test['table']['rows'] ?? []) . "\n";
if (isset($test['errors'])) {
    print_r($test['errors']);
}
