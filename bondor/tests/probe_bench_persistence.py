#!/usr/bin/env python3
"""Execute the exact Hengla params::set body with an in-memory Preferences adapter.

This is source-level persistence evidence, not a flash/NVS hardware measurement.
Usage: python tests/probe_bench_persistence.py /path/to/srot-control-board
"""
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile

root=Path(sys.argv[1]).resolve()
source=(root/'src/comms/params.cpp').read_text()
marker='bool set(const char* name, float value, bool* persisted) {'
a=source.index(marker)
brace=source.index('{',a)
depth=1
b=brace+1
while depth:
    if source[b]=='{': depth+=1
    elif source[b]=='}': depth-=1
    b+=1
body=source[a:b]
# The CAL branch is linked but not exercised; FS_GCS_COMPID is an ordinary float row.
scaffold=r'''
#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
static float live=191.0f;
static const int CALP_NONE=0;
static const char* NVS_NS_PARAMS="params";
struct Row { int cal_id; float* ptr; const char* nvskey; };
static Row s_table[]={{CALP_NONE,&live,"FS_GCS_COMPID"}};
static int indexOf(const char* name) {return std::strcmp(name,"FS_GCS_COMPID")==0?0:-1;}
static bool calSet(int,float) {return false;}
struct Preferences {
 std::map<std::string,float> flash{{"FS_GCS_COMPID",191.0f}};
 int writes=0;
 void begin(const char*,bool) {}
 void end() {}
 float getFloat(const char* key,float def) {auto it=flash.find(key);return it==flash.end()?def:it->second;}
 unsigned putFloat(const char* key,float value) {flash[key]=value;++writes;return sizeof(float);}
} s_prefs;
'''
main=r'''
int main(){
 bool persisted=false;
 assert(set("FS_GCS_COMPID",0.0f,&persisted));
 assert(persisted && live==0.0f && s_prefs.writes==1);
 // Model init's ordinary getFloat reload. No saveAll/PREFLIGHT_STORAGE was called.
 live=191.0f;
 live=s_prefs.getFloat("FS_GCS_COMPID",191.0f);
 assert(live==0.0f);
 std::printf("PASS: one PARAM_SET setter persisted wildcard; simulated reload = %.0f; saveAll calls = 0; writes = %d\n",live,s_prefs.writes);
}
'''
print('params.cpp sha256',hashlib.sha256(source.encode()).hexdigest())
print('extracted set() sha256',hashlib.sha256(body.encode()).hexdigest())
with tempfile.TemporaryDirectory(prefix='bondor-persistence-') as d:
    cpp=Path(d)/'probe.cpp';binary=Path(d)/'probe'
    cpp.write_text(scaffold+body+main)
    subprocess.run(['g++','-std=c++17','-Wall','-Wextra','-Werror',str(cpp),'-o',str(binary)],check=True)
    subprocess.run([str(binary)],check=True)
