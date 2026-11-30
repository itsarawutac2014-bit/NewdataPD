<?php
$_GET['machine'] = 'BHS';
$_GET['month'] = '11';
$_GET['refresh'] = '1';
ob_start();
include __DIR__ . '/../api.php';
$out = ob_get_clean();
$json = json_decode($out, true);
echo "Row 6 (index 5):\n";
print_r($json['data'][5]);
echo "\nOverall Summary:\n";
print_r($json['summary']);
