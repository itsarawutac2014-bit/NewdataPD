<?php
// scratch/build_orders_cache_v2.php
ini_set('memory_limit', '1024M');
set_time_limit(300);

$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';

function gvizQuery($sheet, $tq) {
    global $sheetId;
    $url = "https://docs.google.com/spreadsheets/d/$sheetId/gviz/tq?tqx=out:json&sheet=" . urlencode($sheet) . "&tq=" . urlencode($tq);
    $ctx = stream_context_create(['http' => ['timeout' => 45]]);
    $res = @file_get_contents($url, false, $ctx);
    if (!$res) return null;
    if (preg_match('/google\.visualization\.Query\.setResponse\((.*)\);/s', $res, $m)) {
        return json_decode($m[1], true);
    }
    return null;
}

echo "Fetching order records by type for YUELI...\n";
$types = ['PDR', 'PDW', 'PDS', 'PDF'];
$allTypeRecords = [];
$totalOrders = 0;
$totalWeight = 0;
$totalMeters = 0;

foreach ($types as $t) {
    $tq = "select year(AF), month(AF), day(AF), B, F, count(A), sum(AM), sum(AO) where A is not null and E starts with '$t' group by year(AF), month(AF), day(AF), B, F";
    $res = gvizQuery('ข้อมูลเครื่อง YUELI', $tq);
    $rows = $res['table']['rows'] ?? [];
    echo "$t returned " . count($rows) . " rows\n";
    foreach ($rows as $r) {
        $c = $r['c'] ?? [];
        $yr = intval($c[0]['v'] ?? 2026);
        $mo = intval($c[1]['v'] ?? 0) + 1;
        $day = intval($c[2]['v'] ?? 1);
        $shift = strtoupper(trim($c[3]['v'] ?? 'A'));
        $flute = strtoupper(trim($c[4]['v'] ?? '-'));
        $cnt = intval($c[5]['v'] ?? 0);
        $w = round(floatval($c[6]['v'] ?? 0), 1);
        $m = round(floatval($c[7]['v'] ?? 0), 1);

        $totalOrders += $cnt;
        $totalWeight += $w;
        $totalMeters += $m;

        $allTypeRecords[] = [
            'y' => $yr,
            'm' => $mo,
            'd' => $day,
            's' => $shift,
            'f' => $flute,
            't' => $t,
            'orders' => $cnt,
            'weightKg' => $w,
            'lengthM' => $m
        ];
    }
}

// Fetch OTHER
$tqOther = "select year(AF), month(AF), day(AF), B, F, count(A), sum(AM), sum(AO) where A is not null and not E starts with 'PDR' and not E starts with 'PDW' and not E starts with 'PDS' and not E starts with 'PDF' group by year(AF), month(AF), day(AF), B, F";
$resOther = gvizQuery('ข้อมูลเครื่อง YUELI', $tqOther);
$rowsOther = $resOther['table']['rows'] ?? [];
echo "OTHER returned " . count($rowsOther) . " rows\n";
foreach ($rowsOther as $r) {
    $c = $r['c'] ?? [];
    $yr = intval($c[0]['v'] ?? 2026);
    $mo = intval($c[1]['v'] ?? 0) + 1;
    $day = intval($c[2]['v'] ?? 1);
    $shift = strtoupper(trim($c[3]['v'] ?? 'A'));
    $flute = strtoupper(trim($c[4]['v'] ?? '-'));
    $cnt = intval($c[5]['v'] ?? 0);
    $w = round(floatval($c[6]['v'] ?? 0), 1);
    $m = round(floatval($c[7]['v'] ?? 0), 1);

    $totalOrders += $cnt;
    $totalWeight += $w;
    $totalMeters += $m;

    $allTypeRecords[] = [
        'y' => $yr,
        'm' => $mo,
        'd' => $day,
        's' => $shift,
        'f' => $flute,
        't' => 'OTHER',
        'orders' => $cnt,
        'weightKg' => $w,
        'lengthM' => $m
    ];
}

echo "Total type records: " . count($allTypeRecords) . "\n";
echo "Total orders: $totalOrders | Total Weight: $totalWeight kg | Total Meters: $totalMeters m\n";

// Load existing cache to preserve teams and machine structure
$oldCachePath = __DIR__ . '/../data/orders_cache_2026.json';
$oldCache = file_exists($oldCachePath) ? json_decode(file_get_contents($oldCachePath), true) : [];

$cache = [
    'updatedAt' => date('Y-m-d H:i:s'),
    'year' => 2026,
    'sourceSheetId' => $sheetId,
    'teams' => $oldCache['teams'] ?? [
        'BHS' => ['A' => [], 'B' => []],
        'YUELI' => ['A' => [], 'B' => []],
        'ISOWA' => ['A' => [], 'B' => []]
    ],
    'machines' => [
        'YUELI' => [
            'sheetName' => 'ข้อมูลเครื่อง YUELI',
            'hasOrderData' => true,
            'totalOrders' => $totalOrders,
            'totalWeightKg' => round($totalWeight, 1),
            'totalLengthM' => round($totalMeters, 1),
            'typeRecords' => $allTypeRecords,
            'records' => $oldCache['machines']['YUELI']['records'] ?? [],
            'recentOrders' => $oldCache['machines']['YUELI']['recentOrders'] ?? []
        ],
        'BHS' => [
            'sheetName' => 'ข้อมูลเครื่อง BHS ',
            'hasOrderData' => false,
            'totalOrders' => 0,
            'totalWeightKg' => 0,
            'totalLengthM' => 0,
            'typeRecords' => [],
            'records' => [],
            'recentOrders' => []
        ],
        'ISOWA' => [
            'sheetName' => 'ข้อมูลเครื่อง ISOWA',
            'hasOrderData' => false,
            'totalOrders' => 0,
            'totalWeightKg' => 0,
            'totalLengthM' => 0,
            'typeRecords' => [],
            'records' => [],
            'recentOrders' => []
        ]
    ]
];

file_put_contents($oldCachePath, json_encode($cache, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
echo "Saved to $oldCachePath (" . round(filesize($oldCachePath) / 1024, 1) . " KB)\n";
