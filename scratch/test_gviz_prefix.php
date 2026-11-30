<?php
$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';
$sheetName = 'ข้อมูลเครื่อง YUELI';

// Test gviz query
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

// Test what functions GViz supports for string slicing
$test1 = gvizQuery($sheetName, "select E limit 50");
$samples = [];
if ($test1 && isset($test1['table']['rows'])) {
    foreach ($test1['table']['rows'] as $r) {
        $v = $r['c'][0]['v'] ?? '';
        $samples[] = $v;
    }
}
echo "Sample 50 Wo. No.:\n";
print_r(array_slice($samples, 0, 20));
