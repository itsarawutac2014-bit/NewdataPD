<?php
$data = json_decode(file_get_contents(__DIR__ . '/../data/waste_cache_2026.json'), true);
echo "BHS_11 summary:\n";
print_r($data['items']['BHS_11']['summary']);
echo "\nBHS_11 deptWaste keys:\n";
print_r(array_keys($data['items']['BHS_11']['deptWaste'] ?? []));
if (isset($data['machineShared']['BHS'])) {
    echo "\nmachineShared BHS keys: " . implode(', ', array_keys($data['machineShared']['BHS'])) . "\n";
}
