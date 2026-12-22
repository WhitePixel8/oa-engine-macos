import unittest
import json
from pathlib import Path
from unittest.mock import patch
import tempfile
import numpy as np
from analysis import genre_offline as engine
from analysis.genre_acoustics import acoustic_profile, RATE


class TestOfflineGenre(unittest.TestCase):
    def test_silence_short_and_invalid(self):
        for x in (np.zeros(RATE*3),np.ones(200),np.full(RATE*3,np.nan)):
            self.assertIsNone(acoustic_profile(x))

    def test_tempo_and_structure(self):
        time=np.arange(24*RATE)/RATE
        x=np.sin(2*np.pi*60*time)*np.exp(-20*(time%.5))
        x[(time>=12)&(time<18)]*=.01
        p=acoustic_profile(x)
        self.assertAlmostEqual(p['groove']['tempo'],120,delta=3)
        self.assertGreater(p['groove']['kickLock'],.45)
        self.assertEqual(p['structure'][0]['type'],'intro')
        self.assertEqual(p['structure'][-1]['type'],'outro')
        self.assertEqual(engine.features(p).shape,engine.features(None).shape)
        json.dumps(p,allow_nan=False)

    def test_minorities_missing_profiles_and_second_tag(self):
        x=np.eye(6,512)
        d=np.stack([engine.features(None,120)]*6)
        m=engine.fit(x,d,['House']*5+['Breakbeat'],['Deep House']*4+['',''],np.ones(6),['House']*5+['Breaks'])
        np.testing.assert_array_equal(m['coef'][4:,len(m['classes'])], np.zeros(2))
        a,b=engine.predict(m,x,d)
        self.assertEqual(engine.rank(m,a[-1],b[-1])['top'][0]['genre'],'Breakbeat')
        self.assertEqual(engine.rank(m,a[-1],b[-1])['secondaryGenre'],'')
        self.assertEqual(engine.rank(m,a[0],b[0])['secondaryGenre'],'Deep House')
        self.assertEqual(engine.rank(m,a[-1],b[-1])['confidence'],'low')

    def test_worker_never_opens_local_weights(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'test.npz'
            path.write_bytes(b'broken')
            result={'embedding':[.01]*512,'top':[{'genre':'House'}]}
            with patch.object(engine,'model_path',return_value=path):
                engine.enrich(np.ones(3*RATE),result)
            self.assertNotIn('offlineV2',result)
            self.assertEqual(result['top'][0]['genre'],'House')
