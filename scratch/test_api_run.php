<?php
$_GET['machine'] = 'BHS';
$_GET['month'] = '11';
$_GET['refresh'] = '1';
ob_start();
include __DIR__ . '/../api.php';
$out = ob_get_clean();
$json = json_decode($out, true);
echo 'Success: ' . ($json['success'] ? 'true' : 'false') . "\n";
if (!empty($json['success']) && !empty($json['data'])) {
    echo 'Raw data count: ' . count($json['data']) . "\n";
    foreach ($json['data'] as $r) {
        if ($r['consumption'] > 0 || $r['output'] > 0) {
            echo $r['date'] . ' -> consum: ' . $r['consumption'] . ', output: ' . $r['output'] . ', wasteProd: ' . $r['wasteProduction'] . "\n";
        }
    }
} else {
    echo "Output was:\n" . substr($out, 0, 500) . "\n";
}
