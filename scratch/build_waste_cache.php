<?php
ini_set('memory_limit', '1024M');
set_time_limit(300);
error_reporting(E_ALL & ~E_WARNING & ~E_NOTICE);

$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';
$machines = ['BHS', 'ISOWA', 'YUELI', 'TOTAL'];
$months = range(1, 12);

$cache = [
    'updated_at' => date('c'),
    'machineShared' => [],
    'items' => []
];

// Prime cache
$_GET['refresh'] = '1';
$_GET['sheetId'] = $sheetId;

foreach ($machines as $machine) {
    $cache['machineShared'][$machine] = [];

    foreach ($months as $month) {
        $_GET['machine'] = $machine;
        $_GET['month'] = (string)$month;
        if ($month > 1 || $machine !== 'BHS') {
            unset($_GET['refresh']);
        }

        ob_start();
        include __DIR__ . '/../api.php';
        $out = ob_get_clean();
        
        // Strip any headers or warnings if present
        $bracePos = strpos($out, '{');
        if ($bracePos !== false) {
            $out = substr($out, $bracePos);
        }
        
        $json = json_decode($out, true);

        if (!$json || empty($json['success'])) {
            echo "Failed for $machine month $month (out len: " . strlen($out) . ")\n";
            continue;
        }

        // Extract shared structures once per machine
        if (empty($cache['machineShared'][$machine])) {
            $cache['machineShared'][$machine] = [
                'yearlyTrend' => $json['yearlyTrend'] ?? [],
                'weeklyTrend' => $json['weeklyTrend'] ?? [],
                'deptMonthlyPct' => $json['deptWaste']['monthlyPct'] ?? [],
                'deptMonthlyKg' => $json['deptWaste']['monthlyKg'] ?? []
            ];
        }

        $key = "{$machine}_{$month}";
        $item = [
            'success' => true,
            'source' => 'precomputed_snapshot',
            'usedSheet' => $json['usedSheet'] ?? 'Waste ',
            'meta' => [
                'machine' => $machine,
                'month' => $month,
                'monthName' => $json['meta']['monthNameTh'] ?? '',
                'totalDays' => $json['meta']['totalDays'] ?? 30
            ],
            'data' => $json['data'] ?? [],
            'summary' => $json['summary'] ?? [],
            'weightData' => $json['weightData'] ?? [],
            'weightSummary' => $json['weightSummary'] ?? [],
            'deptWaste' => [
                'dailyPct' => $json['deptWaste']['dailyPct'] ?? [],
                'dailyKg' => $json['deptWaste']['dailyKg'] ?? [],
                'itemTotalsKg' => $json['deptWaste']['itemTotalsKg'] ?? [],
                'itemTotalsPct' => $json['deptWaste']['itemTotalsPct'] ?? [],
                'groupTotalsKg' => $json['deptWaste']['groupTotalsKg'] ?? [],
                'groupTotalsPct' => $json['deptWaste']['groupTotalsPct'] ?? [],
                'comparison' => $json['deptWaste']['comparison'] ?? [],
                'totalWeighedBlKg' => $json['deptWaste']['totalWeighedBlKg'] ?? 0
            ],
            'machineSummaries' => $json['machineSummaries'] ?? []
        ];

        $cache['items'][$key] = $item;
        echo "Done $key (data rows: " . count($item['data']) . ")\n";
    }
}

$dest = __DIR__ . '/../data/waste_cache_2026.json';
$encoded = json_encode($cache, JSON_UNESCAPED_UNICODE);
file_put_contents($dest, $encoded);
echo "Successfully wrote " . strlen($encoded) . " bytes to $dest\n";
echo "Items count: " . count($cache['items']) . "\n";
