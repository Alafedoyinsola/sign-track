param($dir)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft David Desktop'); $s.Rate = 0
$i = 0
foreach ($l in Get-Content "$dir\lines.tsv" -Encoding UTF8) { $i++; $t = $l.Split("`t")[2]; $s.SetOutputToWaveFile("$dir\l$i.wav"); $s.Speak($t) }
$s.SetOutputToNull()
